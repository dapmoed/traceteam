//! Restore of the database from a copy (T34).
//!
//! The restore is prepared before it is executed: the copy is checked apart,
//! a safety copy of the current database is made, the connections are closed,
//! the database file is replaced and the old WAL/SHM files are removed. The
//! settings and the pairings of the device survive the restore, and the
//! generation is changed to a new one (§6: after the restore the generation
//! changes). A failure of any step returns the database to its former state.

use std::path::{Path, PathBuf};

use rusqlite::Connection;
use uuid::Uuid;

use crate::db::backup::{backup_database, verify_database_file, BackupError};
use crate::db::migrate::latest_version;

/// The values of the database that survive the restore.
#[derive(Debug, Clone, Default)]
pub struct PreservedIdentity {
    pub dataset_id: String,
    pub generation_id: String,
    pub as_of_day: String,
    /// The values of the settings of the workspace.
    pub settings: Vec<(String, i64, String)>,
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
                "SELECT jira_base_url, trash_retention_days, standard_workday_minutes FROM workspace_settings WHERE id = 1",
            )
            .map_err(|e| err(format!("Не удалось прочитать настройки базы: {e}")))?;
        let mut rows = stmt
            .query([])
            .map_err(|e| err(format!("Не удалось прочитать настройки базы: {e}")))?;
        if let Some(row) = rows.next().map_err(|e| err(e.to_string()))? {
            let url: String = row.get(0).unwrap_or_default();
            let retention: i64 = row.get(1).unwrap_or(30);
            let minutes: i64 = row.get(2).unwrap_or(480);
            identity.settings.push((url, retention, minutes.to_string()));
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
) -> Result<(), BackupError> {
    if !identity.generation_id.is_empty() {
        conn.execute(
            "UPDATE meta SET generation_id = ?1, dataset_id = ?2, as_of_day = ?3 WHERE id = 1",
            rusqlite::params![new_generation, identity.dataset_id, identity.as_of_day],
        )
        .map_err(|e| err(format!("Не удалось сохранить поколение базы: {e}")))?;
    }
    for (url, retention, minutes) in &identity.settings {
        let minutes: i64 = minutes.parse().unwrap_or(480);
        conn.execute(
            "UPDATE workspace_settings SET jira_base_url = ?1, trash_retention_days = ?2, standard_workday_minutes = ?3 WHERE id = 1",
            rusqlite::params![url, retention, minutes],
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
    let conn = Connection::open_with_flags(source, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| err(format!("Не удалось открыть копию базы: {e}")))?;
    let version: i64 = conn
        .query_row("SELECT schema_version FROM meta WHERE id = 1", [], |row| row.get(0))
        .map_err(|e| err(format!("В копии нет версии схемы: {e}")))?;
    if version > latest_version() {
        return Err(err(format!("Копия сделана более новой версией приложения (схема {version})")));
    }
    Ok(())
}

/// Restores the database from the copy. The connection of the live database
/// has to be closed before the call: the file is replaced.
pub fn restore_database(
    db_path: &Path,
    source: &Path,
    safety_dir: &Path,
    identity: &PreservedIdentity,
) -> Result<RestoreOutcome, BackupError> {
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
    let safety_copy = safety_dir.join(format!("traceteam-safety-{stamp}.db"));
    // The safety copy of the current database is made before the replacement.
    {
        let conn = Connection::open(db_path)
            .map_err(|e| err(format!("Не удалось открыть базу для страховочной копии: {e}")))?;
        backup_database(&conn, &safety_copy)?;
    }

    // The copy is placed next to the database and only then replaces it.
    let staged = parent.join(format!(".{stamp}.restore"));
    std::fs::copy(source, &staged).map_err(|e| {
        let _ = std::fs::remove_file(&staged);
        err(format!("Не удалось подготовить восстановление: {e}"))
    })?;
    // The old WAL and SHM files do not stay next to the new database.
    for suffix in ["-wal", "-shm"] {
        let sidecar = PathBuf::from(format!("{}{suffix}", db_path.to_string_lossy()));
        let _ = std::fs::remove_file(sidecar);
    }
    if let Err(error) = std::fs::rename(&staged, db_path) {
        let _ = std::fs::remove_file(&staged);
        // The database stays as it was.
        let _ = std::fs::copy(&safety_copy, db_path);
        return Err(err(format!("Не удалось заменить базу: {error}")));
    }

    // The preserved values are written back into the restored database. The
    // generation is new: after the restore the dataset is a new generation.
    let new_generation = Uuid::new_v4().to_string();
    let restored = Connection::open(db_path).map_err(|e| err(format!("Не удалось открыть восстановленную базу: {e}")))?;
    if let Err(error) = write_identity(&restored, identity, &new_generation) {
        drop(restored);
        let _ = std::fs::copy(&safety_copy, db_path);
        return Err(error);
    }
    Ok(RestoreOutcome {
        safety_copy,
        generation_id: new_generation,
        preserved_settings: identity.settings.len(),
    })
}
