//! Restore of the database from a copy (T34).
//!
//! The restore is prepared before it is executed: the source is captured before
//! a safety copy is written, the staged copy is checked and migrated, the
//! connections are closed, the database file is replaced and the old WAL/SHM
//! files are removed. The settings and the pairings of the device survive the
//! restore, and the generation is changed to a new one (§6: after the restore
//! the generation changes). A failure of any step returns the database to its
//! former state.

use std::path::{Path, PathBuf};

use rusqlite::Connection;
use uuid::Uuid;

use crate::db::backup::{backup_database, verify_database_file, with_read_only_no_sidecars, BackupError};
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
        if let Some(row) = rows.next().map_err(|e| err(e.to_string()))? {
            identity.dataset_id = row.get(0).unwrap_or_default();
            identity.generation_id = row.get(1).unwrap_or_default();
            identity.as_of_day = row.get(2).unwrap_or_default();
        }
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
        if let Some(row) = rows.next().map_err(|e| err(e.to_string()))? {
            let url: String = row.get(0).unwrap_or_default();
            let retention: i64 = row.get(1).unwrap_or(30);
            let minutes: i64 = row.get(2).unwrap_or(480);
            let hide: i64 = row.get(3).unwrap_or(1);
            identity.settings.push((url, retention, minutes.to_string()));
            identity.hide_children_of_discussed = Some(hide != 0);
        }
    }
    Ok(identity)
}

/// Writes the preserved values back into the restored database. The generation
/// is replaced with a new one: the restored data is a new generation of the
/// dataset, so the devices can replace their copy completely.
fn write_identity(
    conn: &Connection,
    identity: &PreservedIdentity,
    new_generation: &str,
    as_of_day: Option<&str>,
) -> Result<(), BackupError> {
    let day = as_of_day.unwrap_or(identity.as_of_day.as_str());
    if !identity.generation_id.is_empty() {
        conn.execute(
            "UPDATE meta SET generation_id = ?1, dataset_id = ?2, as_of_day = ?3 WHERE id = 1",
            rusqlite::params![new_generation, identity.dataset_id, day],
        )
        .map_err(|e| err(format!("Не удалось сохранить поколение базы: {e}")))?;
    } else if as_of_day.is_some() {
        conn.execute("UPDATE meta SET as_of_day = ?1 WHERE id = 1", rusqlite::params![day])
            .map_err(|e| err(format!("Не удалось сохранить рабочий день базы: {e}")))?;
    }
    for (url, retention, minutes) in &identity.settings {
        let minutes: i64 = minutes.parse().unwrap_or(480);
        conn.execute(
            "UPDATE workspace_settings SET jira_base_url = ?1, trash_retention_days = ?2, standard_workday_minutes = ?3 WHERE id = 1",
            rusqlite::params![url, retention, minutes],
        )
        .map_err(|e| err(format!("Не удалось сохранить настройки базы: {e}")))?;
    }
    if let Some(hide) = identity.hide_children_of_discussed {
        conn.execute(
            "UPDATE workspace_settings SET hide_children_of_discussed = ?1 WHERE id = 1",
            rusqlite::params![if hide { 1 } else { 0 }],
        )
        .map_err(|e| err(format!("Не удалось сохранить настройки базы: {e}")))?;
    }
    Ok(())
}

/// Checks the copy before the restore: the file is opened apart, its
/// integrity, its foreign keys and its version are checked.
pub fn verify_restore_source(source: &Path) -> Result<(), BackupError> {
    if !source.is_file() {
        return Err(err("Файл копии не найден".into()));
    }
    verify_database_file(source)?;
    let version: i64 = with_read_only_no_sidecars(source, |conn| {
        conn.query_row("SELECT schema_version FROM meta WHERE id = 1", [], |row| row.get(0))
            .map_err(|e| err(format!("В копии нет версии схемы: {e}")))
    })?;
    if version > latest_version() {
        return Err(err(format!("Копия сделана более новой версией приложения (схема {version})")));
    }
    if version < 1 {
        return Err(err(format!("Некорректная версия схемы копии: {version}")));
    }
    Ok(())
}

fn remove_sidecars(db_path: &Path) {
    for suffix in ["-wal", "-shm"] {
        let sidecar = PathBuf::from(format!("{}{suffix}", db_path.to_string_lossy()));
        let _ = std::fs::remove_file(sidecar);
    }
}

/// Returns the former database after a failed replacement.
fn rollback_database(db_path: &Path, old: &Path, safety_copy: &Path) {
    remove_sidecars(db_path);
    if old.is_file() && std::fs::rename(old, db_path).is_ok() {
        return;
    }
    let _ = std::fs::copy(safety_copy, db_path);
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
    let staged = parent.join(format!(".{stamp}.restore"));
    if staged.exists() {
        let _ = std::fs::remove_file(&staged);
    }
    std::fs::copy(source, &staged).map_err(|e| {
        let _ = std::fs::remove_file(&staged);
        err(format!("Не удалось зафиксировать выбранную копию: {e}"))
    })?;
    if let Err(e) = verify_database_file(&staged) {
        let _ = std::fs::remove_file(&staged);
        return Err(e);
    }

    // Временный файл проверяется и мигрирует до замены рабочей базы.
    let staged_version: i64 = match with_read_only_no_sidecars(&staged, |c| {
        c.query_row("SELECT schema_version FROM meta WHERE id = 1", [], |row| row.get(0))
            .map_err(|e| err(e.to_string()))
    }) {
        Ok(v) => v,
        Err(e) => {
            let _ = std::fs::remove_file(&staged);
            return Err(err(format!("Не удалось прочитать версию схемы копии: {e}")));
        }
    };
    if staged_version < latest_version() {
        let preserved_day = as_of_day
            .map(|day| day.to_string())
            .unwrap_or_else(|| identity.as_of_day.clone());
        let today = if preserved_day.is_empty() { "1970-01-01" } else { preserved_day.as_str() };
        let options = MigrateOptions {
            today: today.to_string(),
            fail_backup: false,
            backup_dir: Some(safety_dir.to_path_buf()),
        };
        let result = (|| -> Result<(), BackupError> {
            let mut staged_conn = Connection::open(&staged)
                .map_err(|e| err(format!("Не удалось открыть подготовленную копию: {e}")))?;
            migrate_connection(&mut staged_conn, Some(&staged), &options)
                .map_err(|e| err(format!("Не удалось обновить схему копии: {e}")))?;
            Ok(())
        })();
        if let Err(e) = result {
            let _ = std::fs::remove_file(&staged);
            return Err(e);
        }
        if let Err(e) = verify_database_file(&staged) {
            let _ = std::fs::remove_file(&staged);
            return Err(e);
        }
    }

    // 2. Уникальная страховочная копия текущего состояния. Прежние
    // страховочные копии не перезаписываются и не удаляются.
    let token = Uuid::new_v4().simple().to_string();
    let safety_copy = safety_dir.join(format!("traceteam-safety-{stamp}-{}.db", &token[..8]));
    if let Err(e) = (|| -> Result<(), BackupError> {
        let conn = Connection::open(db_path)
            .map_err(|e| err(format!("Не удалось открыть базу для страховочной копии: {e}")))?;
        backup_database(&conn, &safety_copy)
    })() {
        let _ = std::fs::remove_file(&staged);
        return Err(e);
    }

    // 3. Замена файла: прежняя база отводится в сторону и хранится до
    // успешного открытия новой.
    let old = parent.join(format!(".{stamp}.old"));
    if old.exists() {
        let _ = std::fs::remove_file(&old);
    }
    // The staged copy is a single file we own; sidecars left by checking or
    // migration are transient and must not be published next to the database.
    remove_sidecars(&staged);
    remove_sidecars(db_path);
    if db_path.exists() {
        if let Err(e) = std::fs::rename(db_path, &old) {
            let _ = std::fs::remove_file(&staged);
            return Err(err(format!("Не удалось подготовить замену базы: {e}")));
        }
    }
    if let Err(e) = std::fs::rename(&staged, db_path) {
        let _ = std::fs::remove_file(&staged);
        rollback_database(db_path, &old, &safety_copy);
        return Err(err(format!("Не удалось заменить базу: {e}")));
    }

    // 4. Записанные значения и проверка новой базы до удаления старой.
    let new_generation = Uuid::new_v4().to_string();
    let result = (|| -> Result<(), BackupError> {
        let restored = Connection::open(db_path)
            .map_err(|e| err(format!("Не удалось открыть восстановленную базу: {e}")))?;
        write_identity(&restored, identity, &new_generation, as_of_day)?;
        drop(restored);
        verify_database_file(db_path)?;
        Ok(())
    })();
    if let Err(error) = result {
        rollback_database(db_path, &old, &safety_copy);
        return Err(error);
    }
    if old.exists() {
        let _ = std::fs::remove_file(&old);
    }
    Ok(RestoreOutcome {
        safety_copy,
        generation_id: new_generation,
        preserved_settings: identity.settings.len(),
    })
}
