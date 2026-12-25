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
    current_dataset_id, file_fingerprint, list_backups_for_dataset, missed_backup_pending,
    run_daily_backup, run_manual_backup, BackupKind,
};
use crate::db::restore::{
    read_identity, restore_database_checked, verify_restore_source, RestoreOutcome,
};
use rusqlite::Connection;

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
    /// The copy belongs to the current dataset and is safe to rotate (R01).
    pub owned: bool,
}

/// The state of the copies of the database.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupStatusDto {
    pub folder: String,
    pub keep: usize,
    /// The dataset of the live database: the scheduler binds its confirmation
    /// to the set, the folder and the actual file (R04).
    pub dataset_id: String,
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
    /// SHA-256 of the checked contents; the restore confirms this version (R06).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
    pub path: String,
}

fn kind_name(kind: BackupKind) -> &'static str {
    match kind {
        BackupKind::Daily => "daily",
        BackupKind::Manual => "manual",
        BackupKind::PreMigration => "preMigration",
        BackupKind::Safety => "safety",
    }
}

fn entries_of(dir: &Path, dataset_id: Option<&str>) -> Vec<BackupEntryDto> {
    list_backups_for_dataset(dir, dataset_id)
        .into_iter()
        .map(|entry| BackupEntryDto {
            name: entry.name,
            kind: kind_name(entry.kind).to_string(),
            size: entry.size,
            path: entry.path.to_string_lossy().to_string(),
            owned: entry.owned,
        })
        .collect()
}

fn dataset_of(conn: &Connection) -> Result<String, AppErrorDto> {
    current_dataset_id(conn).map_err(|e| err("DB_ERROR", e.0))
}

/// The default folder of the copies: next to the database.
pub fn default_backup_dir(db_path: &Path) -> PathBuf {
    db_path.parent().map(|p| p.join("backups")).unwrap_or_else(|| PathBuf::from("backups"))
}

/// The folder of the copies: the chosen one or the default one. Only the
/// default folder of the application is created; a chosen folder that is not
/// available is reported and never created silently (a network folder may be
/// temporarily disconnected).
pub fn resolve_backup_folder(db_path: &Path, folder: Option<String>) -> Result<PathBuf, AppErrorDto> {
    match folder {
        Some(path) if !path.trim().is_empty() => {
            let dir = PathBuf::from(path);
            if !dir.is_dir() {
                return Err(err("BACKUP_FOLDER_UNAVAILABLE", "Папка резервных копий недоступна".into()));
            }
            Ok(dir)
        }
        _ => {
            let dir = default_backup_dir(db_path);
            std::fs::create_dir_all(&dir).map_err(|e| {
                err(
                    "BACKUP_FOLDER_UNAVAILABLE",
                    format!("Не удалось создать папку резервных копий по умолчанию: {e}"),
                )
            })?;
            Ok(dir)
        }
    }
}

/// The blocking task of the maintenance did not complete.
fn task_error() -> AppErrorDto {
    err(
        "MAINTENANCE_TASK_FAILED",
        "Операция обслуживания не завершена. Повторите действие.".into(),
    )
}

/// The state of the copies of the database. Reading the folder is taken off
/// the main thread: a chosen network folder may answer slowly (review #50).
#[tauri::command]
pub async fn backup_status(
    state: tauri::State<'_, AppState>,
    folder: Option<String>,
    keep: usize,
    today: String,
) -> Result<BackupStatusDto, AppErrorDto> {
    let db = std::sync::Arc::clone(&state.db);
    let db_path = state.db_path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let dir = resolve_backup_folder(&db_path, folder)?;
        let dataset_id = {
            let guard = db
                .lock()
                .map_err(|_| err("DB_LOCKED", "База данных временно занята".into()))?;
            let conn = guard
                .as_ref()
                .ok_or_else(|| err("DB_CLOSED", "База данных закрыта на обслуживание".into()))?;
            dataset_of(conn)?
        };
        Ok(BackupStatusDto {
            folder: dir.to_string_lossy().to_string(),
            keep,
            copies: entries_of(&dir, Some(&dataset_id)),
            dataset_id,
            missed: missed_backup_pending(&dir, &today),
            encrypted: false,
        })
    })
    .await
    .map_err(|_| task_error())?
}

/// Creates the daily copy of the day or a manual copy. The copy stays under the
/// shared database mutex (edits wait for it), but both the copying and the
/// waiting run off the main thread of the window (review #50).
#[tauri::command]
pub async fn run_backup(
    state: tauri::State<'_, AppState>,
    folder: Option<String>,
    keep: usize,
    today: String,
    manual: bool,
    stamp: String,
) -> Result<MaintenanceResultDto, AppErrorDto> {
    let db = std::sync::Arc::clone(&state.db);
    let db_path = state.db_path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let dir = resolve_backup_folder(&db_path, folder)?;
        let guard = db
            .lock()
            .map_err(|_| err("DB_LOCKED", "База данных временно занята".into()))?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| err("DB_CLOSED", "База данных закрыта на обслуживание".into()))?;
        let dataset_id = dataset_of(conn)?;
        let entry = if manual {
            run_manual_backup(conn, &dir, &stamp)
        } else {
            run_daily_backup(conn, &dir, keep, &today)
        }
        .map_err(|e| err("BACKUP_FAILED", e.0))?;
        Ok(MaintenanceResultDto {
            ok: true,
            message: format!("Копия создана: {}", entry.name),
            copies: entries_of(&dir, Some(&dataset_id)),
            generation_id: String::new(),
        })
    })
    .await
    .map_err(|_| task_error())?
}

/// Checks a copy apart before the restore: the integrity, the foreign keys and
/// the version of the scheme are checked. The file checks are blocking work
/// and run off the main thread (review #50).
#[tauri::command]
pub async fn verify_backup(source: String) -> Result<VerifyResultDto, AppErrorDto> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = PathBuf::from(source);
        match verify_restore_source(&path) {
            Ok(()) => {
                let first = file_fingerprint(&path);
                let second = file_fingerprint(&path);
                match (first, second) {
                    (Ok(first), Ok(second)) if first == second => VerifyResultDto {
                        ok: true,
                        message: "База восстановлена: копия проверена, обязательные данные на месте".into(),
                        fingerprint: Some(first),
                        path: path.to_string_lossy().to_string(),
                    },
                    (Ok(_), Ok(_)) => VerifyResultDto {
                        ok: false,
                        message: "Копия изменилась во время проверки. Проверьте её снова".into(),
                        fingerprint: None,
                        path: path.to_string_lossy().to_string(),
                    },
                    (Err(error), _) | (_, Err(error)) => VerifyResultDto {
                        ok: false,
                        message: error.0,
                        fingerprint: None,
                        path: path.to_string_lossy().to_string(),
                    },
                }
            }
            Err(error) => VerifyResultDto {
                ok: false,
                message: error.0,
                fingerprint: None,
                path: path.to_string_lossy().to_string(),
            },
        }
    })
    .await
    .map_err(|_| task_error())
}

/// Restores the database from the copy and always leaves a working connection in
/// `slot`: on any failure the former database is reopened (review #07).
pub fn restore_with_connection(
    slot: &mut Option<Connection>,
    db_path: &Path,
    dir: &Path,
    source: &Path,
) -> Result<RestoreOutcome, AppErrorDto> {
    restore_with_connection_at_day(slot, db_path, dir, source, None)
}

/// Restores the database with the local day of the main machine, so the
/// restored database gets the current working day.
pub fn restore_with_connection_at_day(
    slot: &mut Option<Connection>,
    db_path: &Path,
    dir: &Path,
    source: &Path,
    as_of_day: Option<&str>,
) -> Result<RestoreOutcome, AppErrorDto> {
    restore_with_connection_checked(slot, db_path, dir, source, as_of_day, None)
}

/// Restores the database and confirms the fingerprint of the copy selected by
/// the user (R06). A changed file is refused before the replacement.
pub fn restore_with_connection_checked(
    slot: &mut Option<Connection>,
    db_path: &Path,
    dir: &Path,
    source: &Path,
    as_of_day: Option<&str>,
    expected_fingerprint: Option<&str>,
) -> Result<RestoreOutcome, AppErrorDto> {
    let identity = {
        let conn = slot
            .as_ref()
            .ok_or_else(|| err("DB_CLOSED", "База данных закрыта на обслуживание".into()))?;
        read_identity(conn).map_err(|e| err("RESTORE_FAILED", e.0))?
    };
    let closed = slot.take();
    drop(closed);
    let outcome = restore_database_checked(db_path, source, dir, &identity, as_of_day, expected_fingerprint);
    // The connection is returned on every path, including a refused restore.
    match crate::db::open_connection(db_path) {
        Ok(conn) => {
            // The full workspace is read after opening the replaced database.
            if let Err(read_error) = crate::db::workspace::read_workspace(&conn) {
                let prefix = if outcome.is_ok() {
                    "Восстановление выполнено, но база не читается"
                } else {
                    "Откат восстановления не завершён: база не читается"
                };
                *slot = Some(conn);
                return Err(err(
                    "RESTORE_FAILED",
                    format!("{prefix}: {}. Закройте и снова откройте приложение", read_error.message),
                ));
            }
            *slot = Some(conn);
        }
        Err(reopen_error) => {
            let prefix = if outcome.is_ok() {
                "Восстановление выполнено, но база не открылась"
            } else {
                "Откат восстановления не завершён: база не открылась"
            };
            return Err(err(
                "RESTORE_FAILED",
                format!("{prefix}: {reopen_error}. Закройте и снова откройте приложение"),
            ));
        }
    }
    match outcome {
        Ok(value) => Ok(value),
        Err(e) => {
            if e.0.contains("изменилась после проверки") {
                Err(err("SOURCE_CHANGED", format!("{}. Проверьте копию и подтвердите восстановление снова", e.0)))
            } else if e.0.contains("Откат восстановления не завершён") {
                Err(err("RESTORE_FAILED", format!("{}. Закройте и снова откройте приложение", e.0)))
            } else {
                Err(err(
                    "RESTORE_FAILED",
                    format!("{} Прежняя база сохранена и открыта для работы", e.0),
                ))
            }
        }
    }
}

/// Restores the database from the copy. The writing and the synchronisation are
/// stopped before the file is replaced. The replace itself and the waiting for
/// the shared connection run off the main thread (review #50).
#[tauri::command]
pub async fn restore_backup(
    state: tauri::State<'_, AppState>,
    folder: Option<String>,
    source: String,
    expected_fingerprint: Option<String>,
) -> Result<MaintenanceResultDto, AppErrorDto> {
    let db = std::sync::Arc::clone(&state.db);
    let db_path = state.db_path.clone();
    let clock = state.clock.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let dir = resolve_backup_folder(&db_path, folder)?;
        let source = PathBuf::from(source);
        let day = clock.today_local();
        // The writing and the synchronisation are stopped: the connection is
        // taken out and closed before the file of the database is replaced.
        let mut guard = db
            .lock()
            .map_err(|_| err("DB_LOCKED", "База данных временно занята".into()))?;
        let outcome = restore_with_connection_checked(
            &mut guard,
            &db_path,
            &dir,
            &source,
            Some(&day),
            expected_fingerprint.as_deref(),
        )?;
        let dataset_id = guard.as_ref().map(dataset_of).transpose()?;
        Ok(MaintenanceResultDto {
            ok: true,
            message: format!("База восстановлена из копии {}", source.display()),
            copies: entries_of(&dir, dataset_id.as_deref()),
            generation_id: outcome.generation_id,
        })
    })
    .await
    .map_err(|_| task_error())?
}

/// Chooses the folder of the copies with the native dialog. On a phone there
/// is no folder dialog, so the documents of the application are used.
///
/// The dialog runs on the main thread of the window, while waiting for the
/// user runs on the blocking pool: `blocking_pick_folder` must not be called
/// on the main thread, otherwise the dialog never answers (native check).
#[cfg(desktop)]
async fn chosen_folder(app: &tauri::AppHandle, title: &str) -> Option<std::path::PathBuf> {
    use tauri_plugin_dialog::DialogExt;
    let app = app.clone();
    let title = title.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title(&title)
            .blocking_pick_folder()
            .and_then(|path| path.into_path().ok())
    })
    .await
    .ok()
    .flatten()
}

/// The folder of the copies on a phone: the documents of the application.
#[cfg(not(desktop))]
async fn chosen_folder(app: &tauri::AppHandle, _title: &str) -> Option<std::path::PathBuf> {
    use tauri::Manager;
    app.path().document_dir().ok()
}

/// Chooses the folder of the copies with the native dialog.
#[tauri::command]
pub async fn choose_backup_folder(app: tauri::AppHandle) -> Option<String> {
    chosen_folder(&app, "Папка резервных копий")
        .await
        .map(|path| path.to_string_lossy().to_string())
}
