//! Restore of the database from a copy (T34).
//!
//! The restore is prepared before it is executed: the source is captured before
//! a safety copy is written, the staged copy is checked, migrated and read as a
//! full workspace, the connections are closed, the database file is replaced
//! and the old WAL/SHM files are removed. The settings and the pairings of the
//! device survive the restore, and the generation is changed to a new one (§6:
//! after the restore the generation changes). A failure of any step returns the
//! database to its former state, and a failed rollback is reported.

use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::db::backup::{backup_database_new, file_fingerprint, with_read_only_no_sidecars, BackupError};
use crate::db::migrate::{latest_version, migrate_connection, MigrateOptions};
use crate::util::is_date_only;

/// The values of the database that survive the restore.
#[derive(Debug, Clone, Default)]
pub struct PreservedIdentity {
    pub dataset_id: String,
    pub generation_id: String,
    pub as_of_day: String,
    /// The values of the settings of the workspace.
    pub settings: Vec<(String, i64, String)>,
    /// `hide_children_of_discussed` of the live workspace.
    pub hide_children_of_discussed: Option<bool>,
}

/// The result of a restore.
#[derive(Debug, Clone)]
pub struct RestoreOutcome {
    /// The safety copy of the database before the restore.
    pub safety_copy: PathBuf,
    /// The generation after the restore.
    pub generation_id: String,
    /// The number of the preserved settings.
    pub preserved_settings: usize,
}

fn err(message: String) -> BackupError {
    BackupError(message)
}

/// The durable record of the phase of a restore (R05). It is written before
/// the working database is touched, so the next start can finish or roll back
/// an interrupted replacement.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct RestoreJournal {
    phase: String,
    stamp: String,
    old_name: String,
    staged_name: String,
    safety_path: String,
    new_generation: String,
}

fn journal_path(db_path: &Path, stamp: &str) -> PathBuf {
    let parent = db_path.parent().unwrap_or_else(|| Path::new("."));
    parent.join(format!(".{stamp}.restore-state.json"))
}

fn sync_parent_dir(parent: &Path) {
    if let Ok(dir) = std::fs::File::open(parent) {
        let _ = dir.sync_all();
    }
}

fn write_journal(db_path: &Path, journal: &RestoreJournal) -> Result<(), BackupError> {
    let stamp = &journal.stamp;
    let path = journal_path(db_path, stamp);
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    // Recovery inspects the actual files and generation, so one immutable
    // record before the first move is sufficient for all crash points.
    let bytes = serde_json::to_vec(journal)
        .map_err(|e| err(format!("Не удалось сохранить журнал восстановления: {e}")))?;
    use std::io::Write;
    let tmp = parent.join(format!(".{stamp}.journal-{}", Uuid::new_v4().simple()));
    let mut file = std::fs::File::create_new(&tmp)
        .map_err(|e| err(format!("Не удалось создать журнал восстановления: {e}")))?;
    let written = file.write_all(&bytes).and_then(|_| file.sync_all());
    drop(file);
    // Link publishes a complete file exclusively, even if a journal appeared
    // while we were preparing the replacement. Never truncate another journal.
    let published = written.and_then(|_| std::fs::hard_link(&tmp, &path));
    let _ = std::fs::remove_file(&tmp);
    published.map_err(|e| err(format!("Не удалось сохранить журнал восстановления: {e}")))?;
    sync_parent_dir(parent);
    Ok(())
}

fn clear_journal(db_path: &Path, stamp: &str) {
    let path = journal_path(db_path, stamp);
    if std::fs::symlink_metadata(&path).is_ok() {
        let _ = std::fs::remove_file(&path);
        if let Some(parent) = path.parent() {
            sync_parent_dir(parent);
        }
    }
}

/// Test-only crash point: a child test process exits without unwinding right
/// after the phase has become durable.
pub(crate) fn crash_if_requested(phase: &str) {
    #[cfg(debug_assertions)]
    {
        if let Ok(requested) = std::env::var("TRACETEAM_TEST_CRASH_PHASE") {
            if requested == phase {
                std::process::exit(77);
            }
        }
    }
    #[cfg(not(debug_assertions))]
    {
        let _ = phase;
    }
}

fn generation_of(path: &Path) -> Option<String> {
    with_read_only_no_sidecars(path, |conn| {
        conn.query_row("SELECT generation_id FROM meta WHERE id = 1", [], |row| row.get(0))
            .map_err(|e| BackupError(e.to_string()))
    })
    .ok()
}

/// Validates a candidate file through the same preparation path as a copy
/// (R02), on a temporary copy so the candidate itself is not modified.
fn validate_candidate_file(path: &Path) -> bool {
    if !crate::db::backup::backup_is_regular_file(path) {
        return false;
    }
    let temp_dir = std::env::temp_dir().join(format!("traceteam-candidate-{}", Uuid::new_v4().simple()));
    if std::fs::create_dir_all(&temp_dir).is_err() {
        return false;
    }
    let temp_copy = temp_dir.join("candidate.db");
    let ok = std::fs::copy(path, &temp_copy).is_ok()
        && prepare_database_file(&temp_copy, None, None, None, Some(&temp_dir)).is_ok();
    let _ = std::fs::remove_dir_all(&temp_dir);
    ok
}

/// What the startup recovery did with an interrupted restore.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RecoveryAction {
    None,
    Completed,
    RolledBack,
    RestoredFromSafety,
}

#[derive(Debug, Clone)]
pub struct RecoveryReport {
    pub action: RecoveryAction,
    pub message: Option<String>,
}

/// Called before `open_connection` on startup (R05): recognises an unfinished
/// replacement, validates the candidates through the R02 preparation and
/// either completes the confirmed restore, returns the former database or
/// keeps every file and reports the ambiguity.
pub fn recover_interrupted_restore(db_path: &Path) -> Result<RecoveryReport, BackupError> {
    let parent = db_path.parent().ok_or_else(|| err("Некорректный путь базы".into()))?;
    let stamp = db_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("traceteam")
        .to_string();
    let path = journal_path(db_path, &stamp);
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(RecoveryReport { action: RecoveryAction::None, message: None });
        }
        Err(error) => {
            return Err(err(format!("Не удалось прочитать журнал восстановления: {error}")));
        }
    };
    let journal: RestoreJournal = serde_json::from_slice(&bytes).map_err(|_| {
        err("Журнал восстановления повреждён. Файлы базы сохранены без изменений; обратитесь к резервной копии".into())
    })?;
    let old = parent.join(&journal.old_name);
    let staged = parent.join(&journal.staged_name);
    let safety = PathBuf::from(&journal.safety_path);

    let live_exists = std::fs::symlink_metadata(db_path).is_ok();
    let live_valid = live_exists && validate_candidate_file(db_path);
    let staged_exists = std::fs::symlink_metadata(&staged).is_ok();
    let staged_valid = staged_exists && validate_candidate_file(&staged);
    let old_exists = std::fs::symlink_metadata(&old).is_ok();
    let old_valid = old_exists && validate_candidate_file(&old);
    let live_generation = if live_valid { generation_of(db_path) } else { None };
    let _ = journal.phase;

    let result = (|| -> Result<(RecoveryAction, String), BackupError> {
        if live_valid && live_generation.as_deref() == Some(journal.new_generation.as_str()) {
            // The replacement was published: keep the new database, clean up
            // the former one and the staged temporary file.
            remove_sidecars(db_path);
            if old_exists {
                if old_valid {
                    let _ = std::fs::remove_file(&old);
                } else {
                    let preserved = parent.join(format!(".{stamp}.old-broken-{}", &Uuid::new_v4().simple().to_string()[..8]));
                    let _ = std::fs::rename(&old, &preserved);
                }
            }
            if staged_exists {
                let _ = std::fs::remove_file(&staged);
            }
            clear_journal(db_path, &stamp);
            return Ok((
                RecoveryAction::Completed,
                "Прерванное восстановление завершено: рабочая база целая, поколение согласовано".into(),
            ));
        }
        if live_valid {
            // The working database was not replaced (or was returned): it is
            // the source of truth; only our temporary files are cleaned.
            if staged_exists {
                let _ = std::fs::remove_file(&staged);
            }
            if old_exists {
                let _ = std::fs::remove_file(&old);
            }
            clear_journal(db_path, &stamp);
            return Ok((
                RecoveryAction::RolledBack,
                "Прерванное восстановление отменено: прежняя база сохранена и открыта".into(),
            ));
        }
        // The working path is missing or broken. Preserve the broken file
        // before choosing a validated candidate.
        if live_exists {
            let corrupt = parent.join(format!(".{stamp}.corrupt-{}", &Uuid::new_v4().simple().to_string()[..8]));
            std::fs::rename(db_path, &corrupt)
                .map_err(|e| err(format!("Не удалось сохранить повреждённый файл базы: {e}")))?;
        }
        remove_sidecars(db_path);
        if staged_valid && generation_of(&staged).as_deref() == Some(journal.new_generation.as_str()) {
            std::fs::rename(&staged, db_path)
                .map_err(|e| err(format!("Не удалось завершить восстановление базы: {e}")))?;
            remove_sidecars(db_path);
            if !validate_candidate_file(db_path) {
                return Err(err("Завершённая база не прошла проверку после восстановления".into()));
            }
            if old_exists {
                if old_valid {
                    let _ = std::fs::remove_file(&old);
                } else {
                    let preserved = parent.join(format!(".{stamp}.old-broken-{}", &Uuid::new_v4().simple().to_string()[..8]));
                    let _ = std::fs::rename(&old, &preserved);
                }
            }
            clear_journal(db_path, &stamp);
            return Ok((
                RecoveryAction::Completed,
                "Незавершённое восстановление завершено: открыта подтверждённая копия".into(),
            ));
        }
        if old_valid {
            std::fs::rename(&old, db_path)
                .map_err(|e| err(format!("Не удалось вернуть прежнюю базу: {e}")))?;
            remove_sidecars(db_path);
            if !validate_candidate_file(db_path) {
                return Err(err("Прежняя база не прошла проверку после возврата".into()));
            }
            let mut preserved = String::new();
            if staged_exists {
                let preserved_path = parent.join(format!(".{stamp}.staged-broken-{}", &Uuid::new_v4().simple().to_string()[..8]));
                if std::fs::rename(&staged, &preserved_path).is_ok() {
                    preserved = format!(" Неподтверждённая подготовленная копия сохранена как {}", preserved_path.display());
                }
            }
            clear_journal(db_path, &stamp);
            return Ok((
                RecoveryAction::RolledBack,
                format!("Незавершённое восстановление отменено: возвращена прежняя база.{preserved}"),
            ));
        }
        if safety.is_file() && validate_candidate_file(&safety) {
            std::fs::copy(&safety, db_path)
                .map_err(|e| err(format!("Не удалось восстановить базу из страховочной копии: {e}")))?;
            remove_sidecars(db_path);
            if !validate_candidate_file(db_path) {
                return Err(err("База из страховочной копии не прошла проверку".into()));
            }
            // Preserve the unconfirmed candidates under distinct names: none
            // of their bytes are lost.
            if old_exists {
                let preserved_old = parent.join(format!(".{stamp}.old-broken-{}", &Uuid::new_v4().simple().to_string()[..8]));
                let _ = std::fs::rename(&old, &preserved_old);
            }
            if staged_exists {
                let preserved_staged = parent.join(format!(".{stamp}.staged-broken-{}", &Uuid::new_v4().simple().to_string()[..8]));
                let _ = std::fs::rename(&staged, &preserved_staged);
            }
            clear_journal(db_path, &stamp);
            return Ok((
                RecoveryAction::RestoredFromSafety,
                "База восстановлена из страховочной копии; неподтверждённые файлы сохранены".into(),
            ));
        }
        Err(err(format!(
            "Автоматическое восстановление невозможно: файлы сохранены ({}). Прежняя база: {}, подготовленная: {}",
            parent.display(),
            old.display(),
            staged.display()
        )))
    })();
    match result {
        Ok((action, message)) => Ok(RecoveryReport { action, message: Some(message) }),
        Err(error) => Err(error),
    }
}

/// Reads the values that survive the restore from the current database.
pub fn read_identity(conn: &Connection) -> Result<PreservedIdentity, BackupError> {
    let mut identity = PreservedIdentity::default();
    {
        let mut stmt = conn
            .prepare("SELECT dataset_id, generation_id, as_of_day FROM meta WHERE id = 1")
            .map_err(|e| err(format!("Не удалось прочитать метаданные базы: {e}")))?;
        let mut rows = stmt
            .query([])
            .map_err(|e| err(format!("Не удалось прочитать метаданные базы: {e}")))?;
        let Some(row) = rows.next().map_err(|e| err(e.to_string()))? else {
            return Err(err("В базе нет записи метаданных".into()));
        };
        identity.dataset_id = row.get(0).unwrap_or_default();
        identity.generation_id = row.get(1).unwrap_or_default();
        identity.as_of_day = row.get(2).unwrap_or_default();
    }
    {
        let mut stmt = conn
            .prepare(
                "SELECT jira_base_url, trash_retention_days, standard_workday_minutes, hide_children_of_discussed FROM workspace_settings WHERE id = 1",
            )
            .map_err(|e| err(format!("Не удалось прочитать настройки базы: {e}")))?;
        let mut rows = stmt
            .query([])
            .map_err(|e| err(format!("Не удалось прочитать настройки базы: {e}")))?;
        let Some(row) = rows.next().map_err(|e| err(e.to_string()))? else {
            return Err(err("В базе нет настроек рабочего пространства".into()));
        };
        let url: String = row.get(0).unwrap_or_default();
        let retention: i64 = row.get(1).unwrap_or(30);
        let minutes: i64 = row.get(2).unwrap_or(480);
        let hide: i64 = row.get(3).unwrap_or(1);
        identity.settings.push((url, retention, minutes.to_string()));
        identity.hide_children_of_discussed = Some(hide != 0);
    }
    Ok(identity)
}

/// Writes the preserved values back into the restored database. The generation
/// is replaced with a new one: the restored data is a new generation of the
/// dataset, so the devices can replace their copy completely. Every write must
/// change exactly one row: a copy without the mandatory rows is refused.
fn write_identity(
    conn: &Connection,
    identity: &PreservedIdentity,
    new_generation: &str,
    as_of_day: Option<&str>,
) -> Result<(), BackupError> {
    let day = as_of_day.unwrap_or(identity.as_of_day.as_str());
    if !identity.generation_id.is_empty() {
        let changed = conn
            .execute(
                "UPDATE meta SET generation_id = ?1, dataset_id = ?2, as_of_day = ?3 WHERE id = 1",
                rusqlite::params![new_generation, identity.dataset_id, day],
            )
            .map_err(|e| err(format!("Не удалось сохранить поколение базы: {e}")))?;
        if changed != 1 {
            return Err(err(format!(
                "Не удалось сохранить поколение базы: обновлено строк {changed}, ожидалась 1"
            )));
        }
    } else if as_of_day.is_some() {
        let changed = conn
            .execute("UPDATE meta SET as_of_day = ?1 WHERE id = 1", rusqlite::params![day])
            .map_err(|e| err(format!("Не удалось сохранить рабочий день базы: {e}")))?;
        if changed != 1 {
            return Err(err(format!(
                "Не удалось сохранить рабочий день базы: обновлено строк {changed}, ожидалась 1"
            )));
        }
    }
    let mut settings_updated = false;
    for (url, retention, minutes) in &identity.settings {
        let minutes: i64 = minutes.parse().unwrap_or(480);
        let changed = conn
            .execute(
                "UPDATE workspace_settings SET jira_base_url = ?1, trash_retention_days = ?2, standard_workday_minutes = ?3 WHERE id = 1",
                rusqlite::params![url, retention, minutes],
            )
            .map_err(|e| err(format!("Не удалось сохранить настройки базы: {e}")))?;
        if changed != 1 {
            return Err(err(format!(
                "Не удалось сохранить настройки базы: обновлено строк {changed}, ожидалась 1"
            )));
        }
        settings_updated = true;
    }
    if let Some(hide) = identity.hide_children_of_discussed {
        let changed = conn
            .execute(
                "UPDATE workspace_settings SET hide_children_of_discussed = ?1 WHERE id = 1",
                rusqlite::params![if hide { 1 } else { 0 }],
            )
            .map_err(|e| err(format!("Не удалось сохранить настройки базы: {e}")))?;
        if changed != 1 {
            return Err(err(format!(
                "Не удалось сохранить настройки базы: обновлено строк {changed}, ожидалась 1"
            )));
        }
        settings_updated = true;
    }
    if !settings_updated {
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM workspace_settings WHERE id = 1", [], |row| row.get(0))
            .map_err(|e| err(format!("Не удалось проверить настройки базы: {e}")))?;
        if count != 1 {
            return Err(err("В копии нет обязательных настроек рабочего пространства".into()));
        }
    }
    Ok(())
}

fn meta_version_and_day(path: &Path) -> Result<(i64, String), BackupError> {
    with_read_only_no_sidecars(path, |conn| {
        conn.query_row("SELECT schema_version, as_of_day FROM meta WHERE id = 1", [], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .map_err(|e| err(format!("В копии нет версии схемы: {e}")))
    })
}

/// Checks that the database has every mandatory row and is read as a full
/// workspace DTO (R02). This is the common check before replacement and after
/// writing the preserved identity.
fn validate_prepared_database(conn: &Connection) -> Result<(), BackupError> {
    let meta_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM meta", [], |row| row.get(0))
        .map_err(|e| err(format!("Копия не прошла проверку обязательных данных: {e}")))?;
    if meta_count != 1 {
        return Err(err(format!(
            "Копия не прошла проверку обязательных данных: записей метаданных {meta_count}, ожидалась 1"
        )));
    }
    let (dataset_id, generation_id, rev, as_of_day): (String, String, i64, String) = conn
        .query_row(
            "SELECT dataset_id, generation_id, rev, as_of_day FROM meta WHERE id = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .map_err(|e| err(format!("Копия не прошла проверку метаданных: {e}")))?;
    if dataset_id.trim().is_empty() || generation_id.trim().is_empty() {
        return Err(err("Копия не прошла проверку метаданных: пустой набор данных или поколение".into()));
    }
    if rev < 0 {
        return Err(err(format!("Копия не прошла проверку метаданных: некорректная ревизия {rev}")));
    }
    if !is_date_only(&as_of_day) {
        return Err(err(format!("Копия не прошла проверку метаданных: некорректный рабочий день {as_of_day}")));
    }
    let settings_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM workspace_settings", [], |row| row.get(0))
        .map_err(|e| err(format!("Копия не прошла проверку обязательных данных: {e}")))?;
    if settings_count != 1 {
        return Err(err(format!(
            "Копия не прошла проверку обязательных данных: записей настроек рабочего пространства {settings_count}, ожидалась 1"
        )));
    }
    let (retention, minutes, hide): (i64, i64, i64) = conn
        .query_row(
            "SELECT trash_retention_days, standard_workday_minutes, hide_children_of_discussed FROM workspace_settings WHERE id = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|e| err(format!("Копия не прошла проверку настроек рабочего пространства: {e}")))?;
    if retention < 0 || minutes <= 0 || (hide != 0 && hide != 1) {
        return Err(err("Копия не прошла проверку настроек рабочего пространства".into()));
    }
    let workspace = crate::db::workspace::read_workspace(conn)
        .map_err(|e| err(format!("Копия не читается как рабочее пространство: {}", e.message)))?;
    if workspace.dataset_id.trim().is_empty() || workspace.generation_id.trim().is_empty() {
        return Err(err("Копия не читается как рабочее пространство: пустой набор или поколение".into()));
    }
    Ok(())
}

/// The common preparation of a copy for verification and for replacement
/// (R02): integrity, migrations up to the current scheme, mandatory rows, a
/// full workspace read, and, for a restore, the preserved identity written with
/// a checked number of rows and read again.
fn prepare_database_file(
    path: &Path,
    identity: Option<&PreservedIdentity>,
    new_generation: Option<&str>,
    as_of_day: Option<&str>,
    backup_dir: Option<&Path>,
) -> Result<(), BackupError> {
    crate::db::backup::verify_database_file(path)?;
    let (version, copy_day) = meta_version_and_day(path)?;
    let latest = latest_version();
    if version > latest {
        return Err(err(format!("Копия сделана более новой версией приложения (схема {version})")));
    }
    if version < 1 {
        return Err(err(format!("Некорректная версия схемы копии: {version}")));
    }
    let mut conn = Connection::open(path)
        .map_err(|e| err(format!("Не удалось открыть подготовленную копию: {e}")))?;
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .map_err(|e| err(format!("Не удалось включить внешние ключи копии: {e}")))?;
    if version < latest {
        let today = as_of_day
            .filter(|day| is_date_only(day))
            .map(|day| day.to_string())
            .or_else(|| identity.map(|item| item.as_of_day.clone()))
            .filter(|day| is_date_only(day))
            .unwrap_or_else(|| if is_date_only(&copy_day) { copy_day.clone() } else { "1970-01-01".into() });
        let options = MigrateOptions {
            today,
            fail_backup: false,
            backup_dir: backup_dir.map(|dir| dir.to_path_buf()),
        };
        migrate_connection(&mut conn, Some(path), &options)
            .map_err(|e| err(format!("Не удалось обновить схему копии: {e}")))?;
    }
    validate_prepared_database(&conn)?;
    if let Some(identity) = identity {
        let generation = new_generation.ok_or_else(|| err("Не указано новое поколение базы".into()))?;
        write_identity(&conn, identity, generation, as_of_day)?;
        validate_prepared_database(&conn)?;
    }
    drop(conn);
    remove_sidecars(path);
    Ok(())
}

/// Checks the copy before the restore: the copy is prepared apart in a
/// temporary folder — migrated, complete and readable as a workspace — and the
/// original file of the copy is never modified (R02).
pub fn verify_restore_source(source: &Path) -> Result<(), BackupError> {
    let meta = std::fs::symlink_metadata(source)
        .map_err(|_| err("Файл копии не найден".into()))?;
    if !meta.file_type().is_file() {
        return Err(err("Файл копии не найден".into()));
    }
    let temp_dir = std::env::temp_dir().join(format!("traceteam-verify-{}", Uuid::new_v4().simple()));
    std::fs::create_dir_all(&temp_dir)
        .map_err(|e| err(format!("Не удалось подготовить проверку копии: {e}")))?;
    let temp_copy = temp_dir.join("copy.db");
    let result = (|| -> Result<(), BackupError> {
        std::fs::copy(source, &temp_copy)
            .map_err(|e| err(format!("Не удалось прочитать выбранную копию: {e}")))?;
        prepare_database_file(&temp_copy, None, None, None, Some(&temp_dir))
    })();
    let _ = std::fs::remove_dir_all(&temp_dir);
    result
}

/// Checks the copy and fixes the exact version of the file that was checked
/// (F04). The source is copied into a temporary file of the operation and the
/// check is made there, so the copy itself is never changed. The fingerprint
/// of the source is taken before the check and confirmed right before the
/// result is given: a file that was replaced during the check is refused.
pub fn verify_restore_source_with_fingerprint(source: &Path) -> Result<String, BackupError> {
    let meta = std::fs::symlink_metadata(source)
        .map_err(|_| err("Файл копии не найден".into()))?;
    if !meta.file_type().is_file() {
        return Err(err("Файл копии не найден".into()));
    }
    let before = file_fingerprint(source)?;
    verify_restore_source(source)?;
    let after = file_fingerprint(source)?;
    if before != after {
        return Err(err(
            "Копия изменилась во время проверки. Проверьте её снова".into(),
        ));
    }
    Ok(before)
}

fn remove_sidecars(db_path: &Path) {
    for suffix in ["-wal", "-shm"] {
        let sidecar = PathBuf::from(format!("{}{suffix}", db_path.to_string_lossy()));
        let _ = std::fs::remove_file(sidecar);
    }
}

/// Returns the former database after a failed replacement. Reports a failed
/// rollback instead of silently leaving the working path broken.
fn rollback_database(db_path: &Path, old: &Path, safety_copy: &Path) -> Result<(), String> {
    remove_sidecars(db_path);
    if old.is_file() {
        match std::fs::rename(old, db_path) {
            Ok(()) => return Ok(()),
            Err(rename_error) => {
                if safety_copy.is_file() {
                    return std::fs::copy(safety_copy, db_path)
                        .map(|_| ())
                        .map_err(|copy_error| {
                            format!("прежняя база не возвращена: {rename_error}; копия страховки не записана: {copy_error}")
                        });
                }
                return Err(format!("прежняя база не возвращена: {rename_error}"));
            }
        }
    }
    if safety_copy.is_file() {
        return std::fs::copy(safety_copy, db_path)
            .map(|_| ())
            .map_err(|e| format!("прежняя база не восстановлена из страховочной копии: {e}"));
    }
    Err("прежняя база отсутствует, страховочная копия недоступна".into())
}

/// Restores the database from the copy. The connection of the live database
/// has to be closed before the call: the file is replaced.
pub fn restore_database(
    db_path: &Path,
    source: &Path,
    safety_dir: &Path,
    identity: &PreservedIdentity,
) -> Result<RestoreOutcome, BackupError> {
    restore_database_with_day(db_path, source, safety_dir, identity, None)
}

/// Restores the database with the local day of the main machine. The given
/// day is used for the staged migration and for `meta.as_of_day` of the
/// restored database, so a restore does not bring back an old working day.
pub fn restore_database_with_day(
    db_path: &Path,
    source: &Path,
    safety_dir: &Path,
    identity: &PreservedIdentity,
    as_of_day: Option<&str>,
) -> Result<RestoreOutcome, BackupError> {
    restore_database_checked(db_path, source, safety_dir, identity, as_of_day, None)
}

/// Restores the database and checks the fingerprint of the staged copy against
/// the version that the user confirmed (R06). The check is made on the exact
/// copy that is going to be published.
pub fn restore_database_checked(
    db_path: &Path,
    source: &Path,
    safety_dir: &Path,
    identity: &PreservedIdentity,
    as_of_day: Option<&str>,
    expected_fingerprint: Option<&str>,
) -> Result<RestoreOutcome, BackupError> {
    if let Some(day) = as_of_day {
        if !is_date_only(day) {
            return Err(err(format!("Некорректная рабочая дата восстановления: {day}")));
        }
    }
    verify_restore_source(source)?;
    if !safety_dir.is_dir() {
        return Err(err("Папка резервных копий недоступна".into()));
    }
    let parent = db_path.parent().ok_or_else(|| err("Некорректный путь базы".into()))?;
    let stamp = db_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("traceteam")
        .to_string();

    // 1. Сначала фиксируется источник: копия пользователя копируется во
    // временный файл до создания страховочной копии, поэтому совпадение имён
    // или изменение файла на диске не может подменить выбранную копию.
    if std::fs::symlink_metadata(journal_path(db_path, &stamp)).is_ok() {
        return Err(err("Уже существует журнал восстановления. Откройте приложение заново".into()));
    }
    let token = Uuid::new_v4().simple().to_string();
    let staged = parent.join(format!(".{stamp}.{token}.restore"));
    let old = parent.join(format!(".{stamp}.{token}.old"));
    let mut output = std::fs::File::create_new(&staged)
        .map_err(|e| err(format!("Не удалось создать временную базу: {e}")))?;
    let copied = std::fs::File::open(source)
        .and_then(|mut input| std::io::copy(&mut input, &mut output))
        .and_then(|_| output.sync_all());
    drop(output);
    if let Err(error) = copied {
        let _ = std::fs::remove_file(&staged);
        return Err(err(format!("Не удалось зафиксировать выбранную копию: {error}")));
    }
    if let Some(expected) = expected_fingerprint {
        let actual = file_fingerprint(&staged)?;
        if actual != expected {
            let _ = std::fs::remove_file(&staged);
            return Err(err(
                "Копия изменилась после проверки. Проверьте и подтвердите восстановление снова".into(),
            ));
        }
    }
    let new_generation = Uuid::new_v4().to_string();
    if let Err(e) = prepare_database_file(
        &staged,
        Some(identity),
        Some(&new_generation),
        as_of_day,
        Some(safety_dir),
    ) {
        let _ = std::fs::remove_file(&staged);
        remove_sidecars(&staged);
        return Err(e);
    }

    // 2. Уникальная страховочная копия текущего состояния. Прежние
    // страховочные копии не перезаписываются и не удаляются.
    let token = Uuid::new_v4().simple().to_string();
    let safety_name = format!("traceteam-safety-{stamp}-{token}.db");
    let safety_copy = match Connection::open(db_path)
        .map_err(|e| err(format!("Не удалось открыть базу для страховочной копии: {e}")))
        .and_then(|conn| backup_database_new(&conn, safety_dir, &safety_name))
    {
        Ok(path) => path,
        Err(error) => {
            let _ = std::fs::remove_file(&staged);
            remove_sidecars(&staged);
            return Err(error);
        }
    };

    // 3. Замена файла: перед первым изменением рабочей базы пишется
    // устойчивый журнал фаз (R05), поэтому прерванный процесс распознаётся
    // следующим запуском.
    let staged_name = staged
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(".traceteam.restore")
        .to_string();
    let old_name = old
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(".traceteam.old")
        .to_string();
    let journal = RestoreJournal {
        phase: "prepared".into(),
        stamp: stamp.clone(),
        old_name,
        staged_name,
        safety_path: safety_copy.to_string_lossy().to_string(),
        new_generation: new_generation.clone(),
    };
    if let Err(e) = write_journal(db_path, &journal) {
        let _ = std::fs::remove_file(&staged);
        remove_sidecars(&staged);
        return Err(e);
    }
    crash_if_requested("prepared");
    remove_sidecars(&staged);
    remove_sidecars(db_path);
    if db_path.exists() {
        if let Err(e) = std::fs::rename(db_path, &old) {
            let _ = std::fs::remove_file(&staged);
            clear_journal(db_path, &stamp);
            return Err(err(format!("Не удалось подготовить замену базы: {e}")));
        }
    }
    crash_if_requested("after_rename_old");
    crash_if_requested("moved_old");
    if let Err(e) = std::fs::rename(&staged, db_path) {
        let _ = std::fs::remove_file(&staged);
        return match rollback_database(db_path, &old, &safety_copy) {
            Ok(()) => {
                clear_journal(db_path, &stamp);
                Err(err(format!("Не удалось заменить базу: {e}")))
            }
            Err(rollback) => Err(err(format!(
                "Не удалось заменить базу: {e}. Откат восстановления не завершён: {rollback}"
            ))),
        };
    }
    crash_if_requested("published");

    // 4. Проверка новой базы до удаления старой: полный WorkspaceDto после
    // открытия файла.
    let result = (|| -> Result<(), BackupError> {
        let restored = Connection::open(db_path)
            .map_err(|e| err(format!("Не удалось открыть восстановленную базу: {e}")))?;
        restored
            .execute_batch("PRAGMA foreign_keys = ON;")
            .map_err(|e| err(format!("Не удалось открыть восстановленную базу: {e}")))?;
        validate_prepared_database(&restored)?;
        let workspace = crate::db::workspace::read_workspace(&restored)
            .map_err(|e| err(format!("Восстановленная база не читается: {}", e.message)))?;
        if workspace.generation_id != new_generation {
            return Err(err("Новое поколение восстановленной базы не подтверждено".into()));
        }
        drop(restored);
        crate::db::backup::verify_database_file(db_path)?;
        Ok(())
    })();
    if let Err(error) = result {
        return match rollback_database(db_path, &old, &safety_copy) {
            Ok(()) => {
                clear_journal(db_path, &stamp);
                Err(error)
            }
            Err(rollback) => Err(err(format!(
                "{} Откат восстановления не завершён: {rollback}",
                error.0
            ))),
        };
    }
    crash_if_requested("before_cleanup");
    if old.exists() {
        let _ = std::fs::remove_file(&old);
    }
    clear_journal(db_path, &stamp);
    Ok(RestoreOutcome {
        safety_copy,
        generation_id: new_generation,
        preserved_settings: identity.settings.len(),
    })
}
