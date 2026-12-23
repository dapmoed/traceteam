//! Agreed deadline validation and closure snapshot rules (T14).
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

/// Consistency of composite closure fields:
/// - closedOn/correctedClosedOn/deadlineAtClose are valid dates when present;
/// - correction and deadline snapshot only exist for a closed parent;
/// - a closed parent requires the deadline snapshot;
/// - while the parent stays closed its original closedOn and snapshot are immutable.
pub fn validate_composite_state(
    conn: &Connection,
    task_id: &str,
    deadline: &str,
    closed_on: Option<&str>,
    corrected_closed_on: Option<&str>,
    deadline_at_close: Option<&str>,
) -> Result<(), AppErrorDto> {
    if !is_date_only(deadline) {
        return Err(err("VALIDATION_ERROR", "Требуется согласованный срок Agreed deadline"));
    }
    if let Some(day) = closed_on {
        if !is_date_only(day) {
            return Err(err("VALIDATION_ERROR", "Некорректная дата закрытия"));
        }
    }
    if let Some(day) = corrected_closed_on {
        if !is_date_only(day) {
            return Err(err("VALIDATION_ERROR", "Некорректная скорректированная дата закрытия"));
        }
    }
    if let Some(day) = deadline_at_close {
        if !is_date_only(day) {
            return Err(err("VALIDATION_ERROR", "Некорректный срок, действовавший при закрытии"));
        }
    }
    if closed_on.is_none() && (corrected_closed_on.is_some() || deadline_at_close.is_some()) {
        return Err(err(
            "VALIDATION_ERROR",
            "У открытой составной задачи не должно быть корректировки или снимка срока закрытия",
        ));
    }
    if closed_on.is_some() && deadline_at_close.is_none() {
        return Err(err("VALIDATION_ERROR", "При закрытии требуется снимок действующего срока"));
    }

    let existing: Option<(Option<String>, Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT closed_on, corrected_closed_on, deadline_at_close FROM composites WHERE task_id = ?1",
            params![task_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| err("WRITE_FAILED", &e.to_string()))?;
    if let Some((Some(old_closed), _, old_at_close)) = existing {
        if let Some(new_closed) = closed_on {
            if new_closed != old_closed {
                return Err(err(
                    "CLOSED_ON_IMMUTABLE",
                    "Дата закрытия последней подзадачи неизменяема; используйте корректировку",
                ));
            }
            if old_at_close.as_deref() != deadline_at_close {
                return Err(err("DEADLINE_AT_CLOSE_IMMUTABLE", "Срок, действовавший при закрытии, неизменяем"));
            }
        }
    }
    Ok(())
}

/// A deadline change row must reference a composite task, change the date
/// (old != new), match the current deadline after the update and not repeat.
pub fn validate_deadline_change(
    conn: &Connection,
    task_id: &str,
    old_day: &str,
    new_day: &str,
    event_id: &str,
) -> Result<(), AppErrorDto> {
    if event_id.trim().is_empty() {
        return Err(err("VALIDATION_ERROR", "Не указан идентификатор события изменения срока"));
    }
    if !is_date_only(old_day) || !is_date_only(new_day) {
        return Err(err("VALIDATION_ERROR", "Некорректная дата в истории изменения срока"));
    }
    if old_day == new_day {
        return Err(err("NO_DEADLINE_CHANGE", "Согласованный срок не изменился"));
    }
    let kind: Option<String> = conn
        .query_row("SELECT kind FROM tasks WHERE id = ?1", params![task_id], |r| r.get(0))
        .optional()
        .map_err(|e| err("WRITE_FAILED", &e.to_string()))?;
    match kind.as_deref() {
        Some("composite") => {}
        Some(_) => return Err(err("VALIDATION_ERROR", "Срок согласуется только для составной задачи")),
        None => return Err(err("TASK_NOT_FOUND", "Задача не найдена")),
    }
    let current: Option<String> = conn
        .query_row("SELECT deadline FROM composites WHERE task_id = ?1", params![task_id], |r| r.get(0))
        .optional()
        .map_err(|e| err("WRITE_FAILED", &e.to_string()))?;
    match current {
        Some(deadline) if deadline == new_day => {}
        Some(_) => return Err(err("DEADLINE_MISMATCH", "Новый срок в истории не совпадает с актуальным сроком")),
        None => return Err(err("VALIDATION_ERROR", "Составная задача не найдена")),
    }
    let duplicates: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM deadline_changes WHERE task_id = ?1 AND old_day = ?2 AND new_day = ?3",
            params![task_id, old_day, new_day],
            |r| r.get(0),
        )
        .map_err(|e| err("WRITE_FAILED", &e.to_string()))?;
    if duplicates > 0 {
        return Err(err("DUPLICATE_DEADLINE_CHANGE", "Такое изменение срока уже записано в историю"));
    }
    Ok(())
}
