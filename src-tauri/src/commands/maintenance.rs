//! Commands of the maintenance: copies of the database and the restore (T34).
//!
//! The copies are written into the folder that the user has chosen. The
//! restore replaces the database only after the copy has been checked and a
//! safety copy has been made.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::commands::dto::AppErrorDto;
use crate::commands::workspace::AppState;
use crate::db::backup::{
    list_backups, missed_backup_pending, run_daily_backup, run_manual_backup, BackupKind,
};
use crate::db::restore::{read_identity, restore_database, verify_restore_source};

fn err(code: &str, message: String) -> AppErrorDto {
    AppErrorDto {
        code: code.to_string(),
        message,
        field: None,
        retryable: false,
    }
}

/// One copy of the database for the screen of the settings.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupEntryDto {
    pub name: String,
    pub kind: String,
    pub size: u64,
    pub path: String,
}

/// The state of the copies of the database.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupStatusDto {
    pub folder: String,
    pub keep: usize,
    pub copies: Vec<BackupEntryDto>,
    /// The copy of the day is missing: the application was closed.
    pub missed: bool,
    /// The copies are made by the application and are not encrypted.
    pub encrypted: bool,
}

/// The result of a copy or of a restore.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaintenanceResultDto {
    pub ok: bool,
    pub message: String,
    pub copies: Vec<BackupEntryDto>,
    pub generation_id: String,
}

/// The result of the separate check of a copy.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyResultDto {
    pub ok: bool,
    pub message: String,
}

fn kind_name(kind: BackupKind) -> &'static str {
    match kind {
        BackupKind::Daily => "daily",
        BackupKind::Manual => "manual",
        BackupKind::PreMigration => "preMigration",
        BackupKind::Safety => "safety",
    }
}

fn entries_of(dir: &Path) -> Vec<BackupEntryDto> {
    list_backups(dir)
        .into_iter()
        .map(|entry| BackupEntryDto {
            name: entry.name,
            kind: kind_name(entry.kind).to_string(),
            size: entry.size,
            path: entry.path.to_string_lossy().to_string(),
        })
        .collect()
}

/// The default folder of the copies: next to the database.
pub fn default_backup_dir(db_path: &Path) -> PathBuf {
    db_path.parent().map(|p| p.join("backups")).unwrap_or_else(|| PathBuf::from("backups"))
}

/// The folder of the copies: the chosen one or the default one.
fn folder_of(state: &AppState, folder: Option<String>) -> PathBuf {
    match folder {
        Some(path) if !path.trim().is_empty() => PathBuf::from(path),
        _ => default_backup_dir(&state.db_path),
    }
}

/// The state of the copies of the database.
#[tauri::command]
pub fn backup_status(
    state: tauri::State<'_, AppState>,
    folder: Option<String>,
    keep: usize,
    today: String,
) -> Result<BackupStatusDto, AppErrorDto> {
    let dir = folder_of(&state, folder);
    Ok(BackupStatusDto {
        folder: dir.to_string_lossy().to_string(),
        keep,
        copies: entries_of(&dir),
        missed: missed_backup_pending(&dir, &today),
        encrypted: false,
    })
}

/// Creates the daily copy of the day or a manual copy.
#[tauri::command]
pub fn run_backup(
    state: tauri::State<'_, AppState>,
    folder: Option<String>,
    keep: usize,
    today: String,
    manual: bool,
    stamp: String,
) -> Result<MaintenanceResultDto, AppErrorDto> {
    let dir = folder_of(&state, folder);
    if !dir.is_dir() {
        return Err(err("BACKUP_FOLDER_UNAVAILABLE", "Папка резервных копий недоступна".into()));
    }
    let guard = state
        .db
        .lock()
        .map_err(|_| err("DB_LOCKED", "База данных временно занята".into()))?;
    let conn = guard
        .as_ref()
        .ok_or_else(|| err("DB_CLOSED", "База данных закрыта на обслуживание".into()))?;
    let entry = if manual {
        run_manual_backup(conn, &dir, &stamp)
    } else {
        run_daily_backup(conn, &dir, keep, &today)
    }
    .map_err(|e| err("BACKUP_FAILED", e.0))?;
    Ok(MaintenanceResultDto {
        ok: true,
        message: format!("Копия создана: {}", entry.name),
        copies: entries_of(&dir),
        generation_id: String::new(),
    })
}

/// Checks a copy apart before the restore: the integrity, the foreign keys and
/// the version of the scheme are checked.
#[tauri::command]
pub fn verify_backup(source: String) -> Result<VerifyResultDto, AppErrorDto> {
    match verify_restore_source(&PathBuf::from(source)) {
        Ok(()) => Ok(VerifyResultDto {
            ok: true,
            message: "Копия проверена: целостность и версия схемы в порядке".into(),
        }),
        Err(error) => Ok(VerifyResultDto { ok: false, message: error.0 }),
    }
}

/// Restores the database from the copy. The writing and the synchronisation are
/// stopped before the file is replaced.
#[tauri::command]
pub fn restore_backup(
    state: tauri::State<'_, AppState>,
    folder: Option<String>,
    source: String,
) -> Result<MaintenanceResultDto, AppErrorDto> {
    let db_path = state.db_path.clone();
    let dir = folder_of(&state, folder);
    let source = PathBuf::from(source);
    // The writing and the synchronisation are stopped: the connection is taken
    // out and closed before the file of the database is replaced.
    let mut guard = state
        .db
        .lock()
        .map_err(|_| err("DB_LOCKED", "База данных временно занята".into()))?;
    let identity = {
        let conn = guard
            .as_ref()
            .ok_or_else(|| err("DB_CLOSED", "База данных закрыта на обслуживание".into()))?;
        read_identity(conn).map_err(|e| err("RESTORE_FAILED", e.0))?
    };
    let closed = guard.take();
    drop(closed);
    let outcome = restore_database(&db_path, &source, &dir, &identity)
        .map_err(|e| err("RESTORE_FAILED", e.0))?;
    let reopened = crate::db::open_connection(&db_path).map_err(|e| err("RESTORE_FAILED", e.to_string()))?;
    *guard = Some(reopened);
    Ok(MaintenanceResultDto {
        ok: true,
        message: format!("База восстановлена из копии {}", source.display()),
        copies: entries_of(&dir),
        generation_id: outcome.generation_id,
    })
}

/// Chooses the folder of the copies with the native dialog. On a phone there
/// is no folder dialog, so the documents of the application are used.
#[cfg(desktop)]
fn chosen_folder(app: &tauri::AppHandle, title: &str) -> Option<std::path::PathBuf> {
    use tauri_plugin_dialog::DialogExt;
    app.dialog()
        .file()
        .set_title(title)
        .blocking_pick_folder()
        .and_then(|path| path.into_path().ok())
}

/// The folder of the copies on a phone: the documents of the application.
#[cfg(not(desktop))]
fn chosen_folder(app: &tauri::AppHandle, _title: &str) -> Option<std::path::PathBuf> {
    use tauri::Manager;
    app.path().document_dir().ok()
}

/// Chooses the folder of the copies with the native dialog.
#[tauri::command]
pub fn choose_backup_folder(app: tauri::AppHandle) -> Option<String> {
    chosen_folder(&app, "Папка резервных копий")
        .map(|path| path.to_string_lossy().to_string())
}
