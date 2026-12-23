//! Tauri commands for workspace reading and atomic changes (C4).
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use rusqlite::Connection;

use crate::commands::dto::{AppErrorDto, WorkspaceDto};
use crate::db::transaction::{apply_changes as db_apply_changes, ApplyChangesInput, ApplyChangesResult};
use crate::db::workspace::read_workspace as db_read_workspace;

/// Shared desktop database state. Desktop builds own the single write connection.
/// The connection is an option: the restore takes it out while the file of the
/// database is replaced. The path of the file is kept here: the maintenance
/// commands work with the file, not with the connection.
pub struct AppState {
    pub db: Arc<Mutex<Option<Connection>>>,
    pub db_path: PathBuf,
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

#[tauri::command]
pub fn read_workspace(state: tauri::State<'_, AppState>) -> Result<WorkspaceDto, AppErrorDto> {
    let guard = state.db.lock().map_err(|_| AppErrorDto {
        code: "DB_LOCKED".into(),
        message: "База данных временно занята".into(),
        field: None,
        retryable: true,
    })?;
    let conn = guard.as_ref().ok_or_else(closed_error)?;
    db_read_workspace(conn)
}

#[tauri::command]
pub fn apply_changes(state: tauri::State<'_, AppState>, input: ApplyChangesInput) -> Result<ApplyChangesResult, AppErrorDto> {
    let mut guard = state.db.lock().map_err(|_| AppErrorDto {
        code: "DB_LOCKED".into(),
        message: "База данных временно занята".into(),
        field: None,
        retryable: true,
    })?;
    let conn = guard.as_mut().ok_or_else(closed_error)?;
    db_apply_changes(conn, &input)
}
