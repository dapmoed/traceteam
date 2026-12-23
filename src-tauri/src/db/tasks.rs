//! Task hierarchy validation helpers (C3, T11).
use rusqlite::{params, Connection, OptionalExtension};

use crate::commands::dto::AppErrorDto;
use crate::util::is_date_only;

fn err(code: &str, message: &str) -> AppErrorDto {
    AppErrorDto {
        code: code.to_string(),
        message: message.to_string(),
        field: None,
        retryable: false,
    }
}

pub fn validate_kind_value(kind: &str) -> Result<(), AppErrorDto> {
    if kind != "atomic" && kind != "composite" {
        return Err(err("VALIDATION_ERROR", "Вид задачи должен быть atomic или composite"));
    }
    Ok(())
}

/// Historical kind is immutable: atomic cannot become composite and vice versa.
pub fn check_kind_immutable(conn: &Connection, task_id: &str, incoming_kind: &str) -> Result<(), AppErrorDto> {
    validate_kind_value(incoming_kind)?;
    let existing: Option<String> = conn
        .query_row("SELECT kind FROM tasks WHERE id = ?1", params![task_id], |r| r.get(0))
        .optional()
        .map_err(|e| err("WRITE_FAILED", &e.to_string()))?;
    if let Some(kind) = existing {
        if kind != incoming_kind {
            return Err(err("IMMUTABLE_FIELD", "Вид задачи неизменяем"));
        }
    }
    Ok(())
}

/// The subtype table row must match the task's immutable kind.
pub fn ensure_subtype_matches_kind(conn: &Connection, task_id: &str, expected_kind: &str) -> Result<(), AppErrorDto> {
    let kind: Option<String> = conn
        .query_row("SELECT kind FROM tasks WHERE id = ?1", params![task_id], |r| r.get(0))
        .optional()
        .map_err(|e| err("WRITE_FAILED", &e.to_string()))?;
    if let Some(kind) = kind {
        if kind != expected_kind {
            return Err(err("HIERARCHY_VIOLATION", "Нарушена структура задачи"));
        }
    }
    Ok(())
}

/// Parent must be a top-level composite with an Agreed deadline, and only two levels are allowed.
pub fn validate_parent(conn: &Connection, parent_id: &str) -> Result<(), AppErrorDto> {
    let row: Option<(String, Option<String>)> = conn
        .query_row("SELECT kind, parent_id FROM tasks WHERE id = ?1", params![parent_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()
        .map_err(|e| err("WRITE_FAILED", &e.to_string()))?;
    let (kind, parent_parent) = row.ok_or_else(|| err("HIERARCHY_VIOLATION", "Родительская задача не найдена"))?;
    if kind != "composite" || parent_parent.is_some() {
        return Err(err("HIERARCHY_VIOLATION", "Родитель должен быть составной задачей верхнего уровня"));
    }
    let deadline: Option<(String, String)> = conn
        .query_row(
            "SELECT initial_deadline, deadline FROM composites WHERE task_id = ?1",
            params![parent_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| err("WRITE_FAILED", &e.to_string()))?;
    match deadline {
        Some((initial, current)) if is_date_only(&initial) && is_date_only(&current) => Ok(()),
        _ => Err(err("HIERARCHY_VIOLATION", "Родитель без Agreed deadline недопустим")),
    }
}

/// Composite requires an Agreed deadline; initialDeadline defaults to deadline at creation.
pub fn validate_composite_deadlines(initial: &str, deadline: &str) -> Result<(), AppErrorDto> {
    if !is_date_only(deadline) {
        return Err(err("VALIDATION_ERROR", "Требуется согласованный срок Agreed deadline"));
    }
    if !is_date_only(initial) {
        return Err(err("VALIDATION_ERROR", "Требуется первоначальный согласованный срок"));
    }
    Ok(())
}

/// An atomic task has at most one open cycle (single executor). Closed cycles stay in history.
pub fn validate_single_executor(
    conn: &Connection,
    task_id: &str,
    cycle_id: &str,
    closed_on: Option<&str>,
) -> Result<(), AppErrorDto> {
    let other_open: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM cycles WHERE task_id = ?1 AND id != ?2 AND closed_on IS NULL AND employee_id IS NOT NULL",
            params![task_id, cycle_id],
            |r| r.get(0),
        )
        .map_err(|e| err("WRITE_FAILED", &e.to_string()))?;
    if closed_on.is_none() && other_open > 0 {
        return Err(err("SECOND_EXECUTOR", "У задачи уже есть активный исполнитель"));
    }
    Ok(())
}

/// Latest cycle is the one with the maximum sequence number.
pub fn latest_cycle_id(conn: &Connection, task_id: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT id FROM cycles WHERE task_id = ?1 ORDER BY sequence DESC LIMIT 1",
        params![task_id],
        |r| r.get(0),
    )
    .optional()
}

/// Next position inside the same sibling list.
pub fn next_position(conn: &Connection, parent_id: Option<&str>) -> rusqlite::Result<i64> {
    let max: Option<i64> = match parent_id {
        Some(p) => conn.query_row(
            "SELECT MAX(position) FROM tasks WHERE parent_id = ?1",
            params![p],
            |r| r.get(0),
        )?,
        None => conn.query_row("SELECT MAX(position) FROM tasks WHERE parent_id IS NULL", [], |r| r.get(0))?,
    };
    Ok(max.unwrap_or(-1) + 1)
}
