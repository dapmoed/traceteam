//! Tauri commands for workspace reading and atomic changes (C4).
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use rusqlite::Connection;

use crate::commands::dto::{AppErrorDto, WorkspaceDto};
use crate::db::transaction::{apply_changes as db_apply_changes, ApplyChangesInput, ApplyChangesResult};
use crate::db::workspace::{read_workspace as db_read_workspace, sync_as_of_day};
use crate::util::Clock;

/// Shared desktop database state. Desktop builds own the single write connection.
/// The connection is an option: the restore takes it out while the file of the
/// database is replaced. The path of the file is kept here: the maintenance
/// commands work with the file, not with the connection. The clock gives the
/// local day of the main machine.
pub struct AppState {
    pub db: Arc<Mutex<Option<Connection>>>,
    pub db_path: PathBuf,
    pub clock: Clock,
    /// The lock of the operations of the maintenance: the copies and the
    /// restore are serialized with each other, but not with the edits of the
    /// tasks (F18).
    pub maintenance: Arc<Mutex<()>>,
}

/// The error of a database that is closed for the maintenance.
fn closed_error() -> AppErrorDto {
    AppErrorDto {
        code: "DB_CLOSED".into(),
        message: "База данных закрыта на обслуживание".into(),
        field: None,
        retryable: true,
    }
}

/// The error of a database that is locked by another operation.
fn locked_error() -> AppErrorDto {
    AppErrorDto {
        code: "DB_LOCKED".into(),
        message: "База данных временно занята".into(),
        field: None,
        retryable: true,
    }
}

/// A blocking task of the database did not complete.
fn task_error() -> AppErrorDto {
    AppErrorDto {
        code: "DB_TASK_FAILED".into(),
        message: "Операция с базой данных не завершена. Повторите действие.".into(),
        field: None,
        retryable: true,
    }
}

/// Brings the working day up to the local day before a read or a command.
fn ensure_current_day(conn: &Connection, clock: &Clock) -> Result<(), AppErrorDto> {
    sync_as_of_day(conn, &clock.today_local()).map(|_| ())
}

/// Reads the whole workspace. The SQLite read and the JSON serialisation run
/// on the blocking pool, not on the main thread of the window (review #50):
/// with a long history the full read takes tens of milliseconds and used to
/// freeze the interface. The shared mutex keeps the order of commands and the
/// consistency with the backup and the restore.
#[tauri::command]
pub async fn read_workspace(state: tauri::State<'_, AppState>) -> Result<WorkspaceDto, AppErrorDto> {
    let db = Arc::clone(&state.db);
    let clock = state.clock.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let guard = db.lock().map_err(|_| locked_error())?;
        let conn = guard.as_ref().ok_or_else(closed_error)?;
        ensure_current_day(conn, &clock)?;
        db_read_workspace(conn)
    })
    .await
    .map_err(|_| task_error())?
}

/// Applies one atomic change set in the transaction. The write stays under the
/// same mutex; the blocking part runs off the main thread together with the
/// following read (review #50).
#[tauri::command]
pub async fn apply_changes(
    state: tauri::State<'_, AppState>,
    input: ApplyChangesInput,
) -> Result<ApplyChangesResult, AppErrorDto> {
    let db = Arc::clone(&state.db);
    let clock = state.clock.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = db.lock().map_err(|_| locked_error())?;
        let conn = guard.as_mut().ok_or_else(closed_error)?;
        ensure_current_day(conn, &clock)?;
        db_apply_changes(conn, &input)
    })
    .await
    .map_err(|_| task_error())?
}
