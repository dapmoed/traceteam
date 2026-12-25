//! Atomic apply_changes with operation deduplication and event journal (C3, C4, T07).
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::commands::dto::AppErrorDto;

use super::calendar::{
    validate_absence_dates, validate_calendar_day, validate_calendar_import, validate_calendar_week,
};
use super::deadlines::{validate_composite_state, validate_deadline_change};
use super::periods::{
    baseline_tuple_from_json, validate_baseline_immutable, validate_cycle_periods, validate_period_write,
    BaselineTuple,
};
use super::tasks::{
    check_kind_immutable, ensure_subtype_matches_kind, validate_composite_deadlines, validate_parent,
    validate_single_executor,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteDto {
    pub entity: String,
    pub op: String,
    pub id: String,
    #[serde(default)]
    pub data: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeDto {
    pub entity_kind: String,
    pub entity_id: String,
    #[serde(rename = "type")]
    pub change_type: String,
    #[serde(default)]
    pub before: Option<Value>,
    #[serde(default)]
    pub after: Option<Value>,
    #[serde(default)]
    pub comment: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyChangesInput {
    pub operation_id: String,
    pub generation_id: String,
    pub expected_rev: i64,
    #[serde(default)]
    pub meeting_id: Option<String>,
    #[serde(default)]
    pub writes: Vec<WriteDto>,
    #[serde(default)]
    pub changes: Vec<ChangeDto>,
    #[serde(default)]
    pub at: Option<String>,
    #[serde(default)]
    pub day: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ApplyChangesResult {
    pub operation_id: String,
    pub generation_id: String,
    pub rev: i64,
}

fn err(code: &str, message: &str) -> AppErrorDto {
    AppErrorDto { code: code.into(), message: message.into(), field: None, retryable: false }
}

fn retryable_err(code: &str, message: &str) -> AppErrorDto {
    AppErrorDto { code: code.into(), message: message.into(), field: None, retryable: true }
}

pub fn request_digest(input: &ApplyChangesInput) -> String {
    // Serialize the canonical typed structure (field order is fixed by the struct).
    let canonical = serde_json::to_string(input).unwrap_or_default();
    let mut hasher = Sha256::new();
    hasher.update(canonical.as_bytes());
    hex::encode(hasher.finalize())
}

fn now_iso() -> String {
    // Minimal UTC ISO timestamp without extra dependencies.
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let (h, mi, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    // civil_from_days (Howard Hinnant)
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!("{year:04}-{m:02}-{d:02}T{h:02}:{mi:02}:{s:02}Z")
}

fn data_obj(w: &WriteDto) -> Result<&serde_json::Map<String, Value>, AppErrorDto> {
    match &w.data {
        Some(Value::Object(map)) => Ok(map),
        _ => Err(err("INVALID_WRITE", "Отсутствуют данные записи")),
    }
}

fn req_str<'a>(map: &'a serde_json::Map<String, Value>, key: &str) -> Result<&'a str, AppErrorDto> {
    map.get(key)
        .and_then(|v| v.as_str())
        .ok_or_else(|| AppErrorDto { code: "INVALID_WRITE".into(), message: format!("Не заполнено поле {key}"), field: Some(key.into()), retryable: false })
}

fn opt_str(map: &serde_json::Map<String, Value>, key: &str) -> Option<String> {
    match map.get(key) {
        Some(Value::String(s)) => Some(s.clone()),
        _ => None,
    }
}

fn req_i64(map: &serde_json::Map<String, Value>, key: &str) -> Result<i64, AppErrorDto> {
    map.get(key)
        .and_then(|v| v.as_i64())
        .ok_or_else(|| AppErrorDto { code: "INVALID_WRITE".into(), message: format!("Некорректное числовое поле {key}"), field: Some(key.into()), retryable: false })
}

fn opt_i64(map: &serde_json::Map<String, Value>, key: &str) -> Result<Option<i64>, AppErrorDto> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v
            .as_i64()
            .map(Some)
            .ok_or_else(|| AppErrorDto { code: "INVALID_WRITE".into(), message: format!("Некорректное число в поле {key}"), field: Some(key.into()), retryable: false }),
    }
}

fn opt_bool(map: &serde_json::Map<String, Value>, key: &str) -> bool {
    match map.get(key) {
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_i64().unwrap_or(0) != 0,
        _ => false,
    }
}

fn json_text(map: &serde_json::Map<String, Value>, key: &str) -> Option<String> {
    match map.get(key) {
        None | Some(Value::Null) => None,
        Some(v) => Some(serde_json::to_string(v).unwrap_or_else(|_| "null".into())),
    }
}

fn map_db_error(e: rusqlite::Error) -> AppErrorDto {
    let text = e.to_string();
    if text.contains("FOREIGN KEY") {
        err("FOREIGN_KEY_VIOLATION", "Нарушена ссылочная целостность данных")
    } else if text.contains("UNIQUE") || text.contains("PRIMARY KEY") {
        err("UNIQUE_VIOLATION", "Запись с таким идентификатором уже существует")
    } else if text.contains("CHECK") {
        err("CONSTRAINT_VIOLATION", "Значение не удовлетворяет ограничениям")
    } else if text.contains("third level") {
        err("HIERARCHY_VIOLATION", "Допустимы только два уровня задач")
    } else if text.contains("immutable") {
        err("IMMUTABLE_FIELD", "Поле нельзя изменить")
    } else if text.contains("parent must be composite") || text.contains("child task must be atomic") {
        err("HIERARCHY_VIOLATION", "Нарушена структура задачи")
    } else {
        err("WRITE_FAILED", "Не удалось сохранить изменение")
    }
}

type ExistingCycle = (Option<String>, Option<String>, Option<String>, String);

fn existing_cycle(conn: &Connection, id: &str) -> Result<Option<ExistingCycle>, AppErrorDto> {
    conn.query_row(
        "SELECT employee_id, closed_on, frozen_allocation_json,
                COALESCE((SELECT json_group_array(json_object('id', id, 'start', start, 'end', end, 'workDays', work_days, 'gapBefore', gap_before))
                          FROM (SELECT * FROM periods WHERE cycle_id = cycles.id ORDER BY start, end, id)), '[]')
         FROM cycles WHERE id = ?1",
        params![id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
    )
    .optional()
    .map_err(map_db_error)
}

fn apply_write(conn: &Connection, w: &WriteDto) -> Result<(), AppErrorDto> {
    let op = w.op.as_str();
    match w.entity.as_str() {
        "task" => {
            let d = data_obj(w)?;
            match op {
                "upsert" => {
                    let kind = req_str(d, "kind")?;
                    check_kind_immutable(conn, &w.id, kind)?;
                    if let Some(parent) = opt_str(d, "parentId") {
                        validate_parent(conn, &parent)?;
                    }
                    conn.execute(
                        "INSERT INTO tasks(id, kind, parent_id, title, description, jira_key, position, created_at, trash_group_id)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                         ON CONFLICT(id) DO UPDATE SET
                           parent_id = excluded.parent_id,
                           title = excluded.title,
                           description = excluded.description,
                           jira_key = excluded.jira_key,
                           position = excluded.position,
                           trash_group_id = excluded.trash_group_id",
                        params![
                            w.id,
                            kind,
                            opt_str(d, "parentId"),
                            req_str(d, "title")?,
                            opt_str(d, "description"),
                            opt_str(d, "jiraKey"),
                            d.get("position").and_then(|v| v.as_i64()).unwrap_or(0),
                            req_str(d, "createdAt")?,
                            opt_str(d, "trashGroupId"),
                        ],
                    )
                    .map_err(map_db_error)?;
                }
                "trash" => {
                    let group = opt_str(d, "trashGroupId");
                    conn.execute("UPDATE tasks SET trash_group_id = ?1 WHERE id = ?2", params![group, w.id])
                        .map_err(map_db_error)?;
                }
                "restore" => {
                    conn.execute("UPDATE tasks SET trash_group_id = NULL WHERE id = ?1", params![w.id]).map_err(map_db_error)?;
                }
                "delete" => {
                    conn.execute("DELETE FROM tasks WHERE id = ?1", params![w.id]).map_err(map_db_error)?;
                }
                _ => return Err(err("INVALID_WRITE", "Операция не поддерживается для задачи")),
            }
        }
        "atomic" => {
            let d = data_obj(w)?;
            let task_id = opt_str(d, "taskId").unwrap_or_else(|| w.id.clone());
            match op {
                "upsert" => {
                    ensure_subtype_matches_kind(conn, &task_id, "atomic")?;
                    conn.execute(
                        "INSERT INTO atomic_tasks(task_id, work_type_id, status, first_started_on, first_plan_json, latest_cycle_id)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                         ON CONFLICT(task_id) DO UPDATE SET
                           work_type_id = excluded.work_type_id,
                           status = excluded.status,
                           first_started_on = excluded.first_started_on,
                           first_plan_json = excluded.first_plan_json,
                           latest_cycle_id = excluded.latest_cycle_id",
                        params![
                            task_id,
                            opt_str(d, "workTypeId"),
                            req_str(d, "status")?,
                            opt_str(d, "firstStartedOn"),
                            json_text(d, "firstPlan"),
                            opt_str(d, "latestCycleId"),
                        ],
                    )
                    .map_err(map_db_error)?;
                }
                "delete" => {
                    conn.execute("DELETE FROM atomic_tasks WHERE task_id = ?1", params![w.id]).map_err(map_db_error)?;
                }
                _ => return Err(err("INVALID_WRITE", "Операция не поддерживается для атомарной задачи")),
            }
        }
        "cycle" => {
            let d = data_obj(w)?;
            match op {
                "upsert" => {
                    let existing = existing_cycle(conn, &w.id)?;
                    let employee_id = opt_str(d, "employeeId");
                    if let Some(ref emp) = employee_id {
                        let archived: Option<Option<String>> = conn
                            .query_row("SELECT archived_at FROM employees WHERE id = ?1", params![emp], |row| row.get(0))
                            .optional()
                            .map_err(map_db_error)?;
                        match archived {
                            None => return Err(err("EMPLOYEE_NOT_FOUND", "Сотрудник не найден")),
                            Some(Some(_)) => {
                                // New work cannot be assigned to an archived employee; preserving an existing assignment is allowed.
                                let same = existing.as_ref().and_then(|e| e.0.clone()).as_deref() == Some(emp.as_str());
                                if existing.is_none() || !same {
                                    return Err(err("ARCHIVED_EMPLOYEE", "Нельзя назначить работу архивному сотруднику"));
                                }
                            }
                            Some(None) => {}
                        }
                    }
                    let closed_on = opt_str(d, "closedOn");
                    let frozen_text = json_text(d, "frozenAllocation");
                    let incoming_periods = d
                        .get("periods")
                        .and_then(|v| v.as_array())
                        .cloned()
                        .unwrap_or_default();
                    validate_cycle_periods(&incoming_periods)?;
                    let mut periods_normalized: Vec<Value> = incoming_periods.clone();
                    periods_normalized.sort_by(|a, b| {
                        let key = |v: &Value| {
                            (
                                v.get("start").and_then(|s| s.as_str()).unwrap_or("").to_string(),
                                v.get("end").and_then(|s| s.as_str()).unwrap_or("").to_string(),
                                v.get("id").and_then(|s| s.as_str()).unwrap_or("").to_string(),
                            )
                        };
                        key(a).cmp(&key(b))
                    });
                    if let Some((_, Some(_old_closed), old_frozen, old_periods_json)) = &existing {
                        if closed_on.is_some() {
                            // Closed cycles: periods and frozen allocation are immutable once set.
                            let old_periods: Value = serde_json::from_str(old_periods_json).unwrap_or(Value::Null);
                            let new_periods_val = Value::Array(periods_normalized.clone());
                            if old_periods != new_periods_val {
                                return Err(err("CLOSED_CYCLE_IMMUTABLE", "Нельзя менять периоды закрытого цикла"));
                            }
                            if let Some(old_f) = old_frozen {
                                if frozen_text.as_deref() != Some(old_f.as_str()) {
                                    return Err(err("CLOSED_CYCLE_IMMUTABLE", "Распределение закрытого цикла нельзя перезаписать"));
                                }
                            }
                        }
                    }
                    let cycle_task_id = req_str(d, "taskId")?;
                    ensure_subtype_matches_kind(conn, cycle_task_id, "atomic")?;
                    validate_single_executor(conn, cycle_task_id, &w.id, closed_on.as_deref())?;
                    conn.execute(
                        "INSERT INTO cycles(id, task_id, sequence, employee_id, estimate_min, requested_days, opened_on, closed_on, frozen_allocation_json)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                         ON CONFLICT(id) DO UPDATE SET
                           task_id = excluded.task_id,
                           sequence = excluded.sequence,
                           employee_id = excluded.employee_id,
                           estimate_min = excluded.estimate_min,
                           requested_days = excluded.requested_days,
                           opened_on = excluded.opened_on,
                           closed_on = excluded.closed_on,
                           frozen_allocation_json = excluded.frozen_allocation_json",
                        params![
                            w.id,
                            req_str(d, "taskId")?,
                            req_i64(d, "sequence")?,
                            employee_id,
                            opt_i64(d, "estimateMin")?,
                            opt_i64(d, "requestedDays")?,
                            req_str(d, "openedOn")?,
                            closed_on,
                            frozen_text,
                        ],
                    )
                    .map_err(map_db_error)?;
                    conn.execute("DELETE FROM periods WHERE cycle_id = ?1", params![w.id]).map_err(map_db_error)?;
                    for pv in &periods_normalized {
                        let period_id = pv.get("id").and_then(|v| v.as_str()).ok_or_else(|| err("INVALID_WRITE", "Период без идентификатора"))?;
                        conn.execute(
                            "INSERT INTO periods(id, cycle_id, start, end, work_days, gap_before) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                            params![
                                period_id,
                                w.id,
                                pv.get("start").and_then(|v| v.as_str()).unwrap_or(""),
                                pv.get("end").and_then(|v| v.as_str()).unwrap_or(""),
                                pv.get("workDays").and_then(|v| v.as_i64()).unwrap_or(0),
                                pv.get("gapBefore").and_then(|v| v.as_i64()).unwrap_or(0),
                            ],
                        )
                        .map_err(map_db_error)?;
                    }
                }
                "delete" => {
                    conn.execute("DELETE FROM frozen_days WHERE cycle_id = ?1", params![w.id]).map_err(map_db_error)?;
                    conn.execute("DELETE FROM periods WHERE cycle_id = ?1", params![w.id]).map_err(map_db_error)?;
                    conn.execute("DELETE FROM cycles WHERE id = ?1", params![w.id]).map_err(map_db_error)?;
                }
                _ => return Err(err("INVALID_WRITE", "Операция не поддерживается для цикла")),
            }
        }
        "period" => {
            let d = data_obj(w)?;
            if op == "delete" {
                conn.execute("DELETE FROM periods WHERE id = ?1", params![w.id]).map_err(map_db_error)?;
                return Ok(());
            }
            if op != "upsert" {
                return Err(err("INVALID_WRITE", "Операция не поддерживается для периода"));
            }
            let cycle_id = opt_str(d, "cycleId").ok_or_else(|| err("INVALID_WRITE", "Период без цикла"))?;
            let closed: Option<Option<String>> = conn
                .query_row("SELECT closed_on FROM cycles WHERE id = ?1", params![cycle_id], |r| r.get(0))
                .optional()
                .map_err(map_db_error)?;
            if let Some(Some(_)) = closed {
                return Err(err("CLOSED_CYCLE_IMMUTABLE", "Нельзя менять периоды закрытого цикла"));
            }
            let start = req_str(d, "start")?;
            let end = req_str(d, "end")?;
            let work_days = req_i64(d, "workDays")?;
            let gap_before = d.get("gapBefore").and_then(|v| v.as_i64()).unwrap_or(0);
            validate_period_write(conn, &w.id, &cycle_id, start, end, work_days, gap_before)?;
            conn.execute(
                "INSERT INTO periods(id, cycle_id, start, end, work_days, gap_before) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(id) DO UPDATE SET cycle_id = excluded.cycle_id, start = excluded.start, end = excluded.end,
                   work_days = excluded.work_days, gap_before = excluded.gap_before",
                params![w.id, cycle_id, start, end, work_days, gap_before],
            )
            .map_err(map_db_error)?;
        }
        "baseline_period" => {
            let d = data_obj(w)?;
            if op == "delete" {
                conn.execute("DELETE FROM baseline_periods WHERE task_id = ?1", params![w.id]).map_err(map_db_error)?;
                return Ok(());
            }
            if op != "upsert" {
                return Err(err("INVALID_WRITE", "Операция не поддерживается для исходного плана"));
            }
            let task_id = req_str(d, "taskId")?;
            let employee_id = req_str(d, "employeeId")?;
            let start = req_str(d, "start")?;
            let end = req_str(d, "end")?;
            let work_days = d.get("workDays").and_then(|v| v.as_i64()).unwrap_or(1);
            let gap_before = d.get("gapBefore").and_then(|v| v.as_i64()).unwrap_or(0);
            let exists: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM baseline_periods WHERE task_id = ?1 AND employee_id = ?2 AND start = ?3 AND end = ?4 AND work_days = ?5 AND gap_before = ?6",
                    params![task_id, employee_id, start, end, work_days, gap_before],
                    |r| r.get(0),
                )
                .map_err(map_db_error)?;
            if exists == 0 {
                conn.execute(
                    "INSERT INTO baseline_periods(task_id, employee_id, start, end, work_days, gap_before) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![task_id, employee_id, start, end, work_days, gap_before],
                )
                .map_err(map_db_error)?;
            }
        }
        "frozen_day" => {
            let d = data_obj(w)?;
            if op != "upsert" {
                return Err(err("INVALID_WRITE", "Операция не поддерживается для замороженного дня"));
            }
            let cycle_id = req_str(d, "cycleId")?;
            let day = req_str(d, "day")?;
            let cycle_state: Option<(Option<String>, Option<String>)> = conn
                .query_row(
                    "SELECT closed_on, frozen_allocation_json FROM cycles WHERE id = ?1",
                    params![cycle_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(map_db_error)?;
            let (closed_on, frozen_snapshot) = match cycle_state {
                None => return Err(err("CYCLE_NOT_FOUND", "Цикл не найден")),
                Some(state) => state,
            };
            if closed_on.is_none() {
                return Err(err(
                    "CYCLE_NOT_CLOSED",
                    "Замороженное распределение допустимо только для закрытого цикла",
                ));
            }
            let minutes = d.get("minutes").and_then(|v| v.as_i64()).unwrap_or(0);
            let overflow = d.get("overflowMin").and_then(|v| v.as_i64()).unwrap_or(0);
            let by_duration = if opt_bool(d, "estimatedByDuration") { 1 } else { 0 };
            let employee_id = req_str(d, "employeeId")?;
            let snapshot_text = match frozen_snapshot {
                None => return Err(err("CLOSED_CYCLE_IMMUTABLE", "У закрытого цикла нет замороженного распределения")),
                Some(text) => text,
            };
            let snapshot: Value = serde_json::from_str(&snapshot_text)
                .map_err(|_| err("CLOSED_CYCLE_IMMUTABLE", "Повреждённый снимок замороженного распределения"))?;
            let snapshot_matches = snapshot
                .as_array()
                .and_then(|days| days.iter().find(|v| v.get("day").and_then(|x| x.as_str()) == Some(day)))
                .map(|entry| {
                    entry.get("minutes").and_then(|v| v.as_i64()) == Some(minutes)
                        && entry.get("overflowMin").and_then(|v| v.as_i64()) == Some(overflow)
                        && entry.get("employeeId").and_then(|v| v.as_str()) == Some(employee_id)
                        && entry.get("estimatedByDuration").and_then(|v| v.as_bool()).unwrap_or(false) == (by_duration == 1)
                })
                .unwrap_or(false);
            if !snapshot_matches {
                return Err(err(
                    "CLOSED_CYCLE_IMMUTABLE",
                    "Замороженное распределение не соответствует снимку цикла",
                ));
            }
            let existing: Option<(i64, i64, i64)> = conn
                .query_row(
                    "SELECT minutes, overflow_min, estimated_by_duration FROM frozen_days WHERE cycle_id = ?1 AND day = ?2",
                    params![cycle_id, day],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()
                .map_err(map_db_error)?;
            if let Some((em, eo, eb)) = existing {
                if (em, eo, eb) != (minutes, overflow, by_duration) {
                    return Err(err("CLOSED_CYCLE_IMMUTABLE", "Замороженное распределение нельзя перезаписать"));
                }
                return Ok(());
            }
            conn.execute(
                "INSERT INTO frozen_days(cycle_id, day, employee_id, minutes, overflow_min, estimated_by_duration) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![cycle_id, day, employee_id, minutes, overflow, by_duration],
            )
            .map_err(map_db_error)?;
        }
        "composite" => {
            let d = data_obj(w)?;
            if op == "delete" {
                conn.execute("DELETE FROM composites WHERE task_id = ?1", params![w.id]).map_err(map_db_error)?;
                return Ok(());
            }
            if op != "upsert" {
                return Err(err("INVALID_WRITE", "Операция не поддерживается для составной задачи"));
            }
            let task_id = opt_str(d, "taskId").unwrap_or_else(|| w.id.clone());
            ensure_subtype_matches_kind(conn, &task_id, "composite")?;
            let initial = req_str(d, "initialDeadline")?;
            let deadline = req_str(d, "deadline")?;
            validate_composite_deadlines(initial, deadline)?;
            if let Some(existing_initial) = conn
                .query_row("SELECT initial_deadline FROM composites WHERE task_id = ?1", params![task_id], |r| r.get::<_, String>(0))
                .optional()
                .map_err(map_db_error)?
            {
                if existing_initial != initial {
                    return Err(err("INITIAL_DEADLINE_IMMUTABLE", "Первоначальный согласованный срок неизменяем"));
                }
            }
            let closed_on = opt_str(d, "closedOn");
            let corrected_closed_on = opt_str(d, "correctedClosedOn");
            let deadline_at_close = opt_str(d, "deadlineAtClose");
            validate_composite_state(
                conn,
                &task_id,
                deadline,
                closed_on.as_deref(),
                corrected_closed_on.as_deref(),
                deadline_at_close.as_deref(),
            )?;
            conn.execute(
                "INSERT INTO composites(task_id, lead_analyst_id, initial_deadline, deadline, closed_on, corrected_closed_on, deadline_at_close)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(task_id) DO UPDATE SET
                   lead_analyst_id = excluded.lead_analyst_id,
                   deadline = excluded.deadline,
                   closed_on = excluded.closed_on,
                   corrected_closed_on = excluded.corrected_closed_on,
                   deadline_at_close = excluded.deadline_at_close",
                params![
                    task_id,
                    opt_str(d, "leadAnalystId"),
                    initial,
                    deadline,
                    closed_on,
                    corrected_closed_on,
                    deadline_at_close,
                ],
            )
            .map_err(map_db_error)?;
        }
        "dependency" => {
            let d = data_obj(w)?;
            match op {
                "upsert" => {
                    conn.execute(
                        "INSERT INTO dependencies(id, predecessor_id, successor_id) VALUES (?1, ?2, ?3)",
                        params![w.id, req_str(d, "predecessorId")?, req_str(d, "successorId")?],
                    )
                    .map_err(map_db_error)?;
                }
                "delete" => {
                    conn.execute("DELETE FROM dependencies WHERE id = ?1", params![w.id]).map_err(map_db_error)?;
                }
                _ => return Err(err("INVALID_WRITE", "Операция не поддерживается для зависимости")),
            }
        }
        "role" => {
            let d = data_obj(w)?;
            if op == "archive" {
                conn.execute("UPDATE roles SET archived_at = COALESCE(?1, ?2) WHERE id = ?3", params![opt_str(d, "archivedAt"), now_iso(), w.id])
                    .map_err(map_db_error)?;
            } else {
                conn.execute(
                    "INSERT INTO roles(id, name, color, archived_at) VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(id) DO UPDATE SET name = excluded.name, color = excluded.color, archived_at = excluded.archived_at",
                    params![w.id, req_str(d, "name")?, opt_str(d, "color"), opt_str(d, "archivedAt")],
                )
                .map_err(map_db_error)?;
            }
        }
        "employee" => {
            let d = data_obj(w)?;
            if op == "archive" {
                conn.execute("UPDATE employees SET archived_at = COALESCE(?1, ?2) WHERE id = ?3", params![opt_str(d, "archivedAt"), now_iso(), w.id])
                    .map_err(map_db_error)?;
            } else {
                conn.execute(
                    "INSERT INTO employees(id, role_id, full_name, color, archived_at) VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT(id) DO UPDATE SET role_id = excluded.role_id, full_name = excluded.full_name,
                       color = excluded.color, archived_at = excluded.archived_at",
                    params![w.id, req_str(d, "roleId")?, req_str(d, "fullName")?, req_str(d, "color")?, opt_str(d, "archivedAt")],
                )
                .map_err(map_db_error)?;
            }
        }
        "work_type" => {
            let d = data_obj(w)?;
            if op == "archive" {
                conn.execute("UPDATE work_types SET archived_at = COALESCE(?1, ?2) WHERE id = ?3", params![opt_str(d, "archivedAt"), now_iso(), w.id])
                    .map_err(map_db_error)?;
            } else {
                conn.execute(
                    "INSERT INTO work_types(id, name, color, archived_at) VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(id) DO UPDATE SET name = excluded.name, color = excluded.color, archived_at = excluded.archived_at",
                    params![w.id, req_str(d, "name")?, req_str(d, "color")?, opt_str(d, "archivedAt")],
                )
                .map_err(map_db_error)?;
            }
        }
        "absence_type" => {
            let d = data_obj(w)?;
            if op == "archive" {
                conn.execute("UPDATE absence_types SET archived_at = COALESCE(?1, ?2) WHERE id = ?3", params![opt_str(d, "archivedAt"), now_iso(), w.id])
                    .map_err(map_db_error)?;
            } else {
                conn.execute(
                    "INSERT INTO absence_types(id, code, name, unavailable, archived_at) VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT(id) DO UPDATE SET code = excluded.code, name = excluded.name, unavailable = excluded.unavailable, archived_at = excluded.archived_at",
                    params![w.id, req_str(d, "code")?, req_str(d, "name")?, if opt_bool(d, "unavailable") { 1 } else { 0 }, opt_str(d, "archivedAt")],
                )
                .map_err(map_db_error)?;
            }
        }
        "template" => {
            let d = data_obj(w)?;
            if op == "archive" {
                conn.execute("UPDATE templates SET archived_at = COALESCE(?1, ?2) WHERE id = ?3", params![opt_str(d, "archivedAt"), now_iso(), w.id])
                    .map_err(map_db_error)?;
            } else {
                conn.execute(
                    "INSERT INTO templates(id, name, description, archived_at) VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, archived_at = excluded.archived_at",
                    params![w.id, req_str(d, "name")?, opt_str(d, "description"), opt_str(d, "archivedAt")],
                )
                .map_err(map_db_error)?;
            }
        }
        "template_row" => {
            let d = data_obj(w)?;
            if op == "delete" {
                conn.execute(
                    "DELETE FROM template_edges WHERE (predecessor_row_id = ?1 OR successor_row_id = ?1)",
                    params![w.id],
                )
                .map_err(map_db_error)?;
                conn.execute("DELETE FROM template_rows WHERE id = ?1", params![w.id]).map_err(map_db_error)?;
            } else {
                conn.execute(
                    "INSERT INTO template_rows(id, template_id, position, title, work_type_id, duration_days, estimate_min) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                     ON CONFLICT(id) DO UPDATE SET template_id = excluded.template_id, position = excluded.position, title = excluded.title,
                       work_type_id = excluded.work_type_id, duration_days = excluded.duration_days, estimate_min = excluded.estimate_min",
                    params![
                        w.id,
                        req_str(d, "templateId")?,
                        d.get("position").and_then(|v| v.as_i64()).unwrap_or(0),
                        req_str(d, "title")?,
                        opt_str(d, "workTypeId"),
                        opt_i64(d, "durationDays")?,
                        opt_i64(d, "estimateMin")?,
                    ],
                )
                .map_err(map_db_error)?;
            }
        }
        "template_edge" => {
            let d = data_obj(w)?;
            if op == "delete" {
                conn.execute(
                    "DELETE FROM template_edges WHERE template_id = ?1 AND predecessor_row_id = ?2 AND successor_row_id = ?3",
                    params![req_str(d, "templateId")?, req_str(d, "predecessorRowId")?, req_str(d, "successorRowId")?],
                )
                .map_err(map_db_error)?;
            } else {
                conn.execute(
                    "INSERT OR IGNORE INTO template_edges(template_id, predecessor_row_id, successor_row_id) VALUES (?1, ?2, ?3)",
                    params![req_str(d, "templateId")?, req_str(d, "predecessorRowId")?, req_str(d, "successorRowId")?],
                )
                .map_err(map_db_error)?;
            }
        }
        "note" => {
            match op {
                "delete" => {
                    // The delete write of the application carries only the id
                    // (the owner's personal note is removed by the command).
                    conn.execute("DELETE FROM notes WHERE id = ?1", params![w.id]).map_err(map_db_error)?;
                    return Ok(());
                }
                "upsert" => {}
                _ => return Err(err("INVALID_WRITE", "Операция не поддерживается для заметки")),
            }
            let d = data_obj(w)?;
            match op {
                "upsert" => {
                    conn.execute(
                        "INSERT INTO notes(id, scope, subject_id, meeting_id, body, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                         ON CONFLICT(id) DO UPDATE SET scope = excluded.scope, subject_id = excluded.subject_id,
                           meeting_id = excluded.meeting_id, body = excluded.body, updated_at = excluded.updated_at",
                        params![
                            w.id,
                            req_str(d, "scope")?,
                            req_str(d, "subjectId")?,
                            opt_str(d, "meetingId"),
                            req_str(d, "body")?,
                            req_str(d, "createdAt")?,
                            req_str(d, "updatedAt")?,
                        ],
                    )
                    .map_err(map_db_error)?;
                }
                "delete" => {}
                _ => return Err(err("INVALID_WRITE", "Операция не поддерживается для заметки")),
            }
        }
        "meeting" => {
            let d = data_obj(w)?;
            if op != "upsert" {
                return Err(err("INVALID_WRITE", "Операция не поддерживается для встречи"));
            }
            let snapshot = opt_str(d, "finalSnapshotJson");
            if let Some((Some(old),)) = conn
                .query_row("SELECT final_snapshot_json FROM meetings WHERE id = ?1", params![w.id], |r| Ok((r.get::<_, Option<String>>(0)?,)))
                .optional()
                .map_err(map_db_error)?
            {
                if snapshot.as_deref() != Some(old.as_str()) {
                    return Err(err("MEETING_FINALIZED", "Итоговый снимок встречи неизменяем"));
                }
            }
            conn.execute(
                "INSERT INTO meetings(id, started_at, ended_at, previous_end, stage, cursor_id, notes, final_snapshot_json, meeting_day)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(id) DO UPDATE SET started_at = excluded.started_at, ended_at = excluded.ended_at,
                   previous_end = excluded.previous_end, stage = excluded.stage, cursor_id = excluded.cursor_id,
                   notes = excluded.notes, final_snapshot_json = excluded.final_snapshot_json,
                   meeting_day = COALESCE(excluded.meeting_day, meetings.meeting_day)",
                params![
                    w.id,
                    req_str(d, "startedAt")?,
                    opt_str(d, "endedAt"),
                    opt_str(d, "previousEnd"),
                    d.get("stage").and_then(|v| v.as_i64()).unwrap_or(1),
                    opt_str(d, "cursorId"),
                    opt_str(d, "notes"),
                    snapshot,
                    opt_str(d, "date"),
                ],
            )
            .map_err(map_db_error)?;
        }
        "agenda_item" => {
            let d = data_obj(w)?;
            conn.execute(
                "INSERT INTO agenda_items(meeting_id, stage, subject_kind, subject_id, position, discussed_at, skipped_reason)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(meeting_id, stage, subject_kind, subject_id) DO UPDATE SET
                   position = excluded.position, discussed_at = excluded.discussed_at, skipped_reason = excluded.skipped_reason",
                params![
                    req_str(d, "meetingId")?,
                    d.get("stage").and_then(|v| v.as_i64()).unwrap_or(1),
                    req_str(d, "subjectKind")?,
                    req_str(d, "subjectId")?,
                    d.get("position").and_then(|v| v.as_i64()).unwrap_or(0),
                    opt_str(d, "discussedAt"),
                    opt_str(d, "skippedReason"),
                ],
            )
            .map_err(map_db_error)?;
        }
        "deadline_change" => {
            let d = data_obj(w)?;
            let task_id = req_str(d, "taskId")?;
            let old_day = req_str(d, "oldDay")?;
            let new_day = req_str(d, "newDay")?;
            let event_id = opt_str(d, "eventId").unwrap_or_else(|| format!("evt-{}", w.id));
            validate_deadline_change(conn, task_id, old_day, new_day, &event_id)?;
            conn.execute(
                "INSERT INTO deadline_changes(id, task_id, old_day, new_day, comment, event_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![w.id, task_id, old_day, new_day, opt_str(d, "comment"), event_id],
            )
            .map_err(map_db_error)?;
        }
        "trash_group" => {
            let d = data_obj(w)?;
            if op == "delete" {
                conn.execute("DELETE FROM trash_groups WHERE id = ?1", params![w.id]).map_err(map_db_error)?;
                return Ok(());
            }
            conn.execute(
                "INSERT INTO trash_groups(id, removed_at, root_id) VALUES (?1, ?2, ?3)
                 ON CONFLICT(id) DO UPDATE SET removed_at = excluded.removed_at, root_id = excluded.root_id",
                params![w.id, req_str(d, "removedAt")?, req_str(d, "rootId")?],
            )
            .map_err(map_db_error)?;
        }
        "calendar_day" => {
            let d = data_obj(w)?;
            let day = opt_str(d, "day").unwrap_or_else(|| w.id.clone());
            let layer = opt_str(d, "layer").unwrap_or_else(|| "override".into());
            if op == "delete" {
                if layer != "import" && layer != "override" {
                    return Err(err("VALIDATION_ERROR", "Некорректный слой календаря"));
                }
                conn.execute(
                    "DELETE FROM calendar_days WHERE day = ?1 AND layer = ?2",
                    params![day, layer],
                )
                .map_err(map_db_error)?;
                return Ok(());
            }
            let kind = req_str(d, "kind")?;
            let minutes = d.get("minutes").and_then(|v| v.as_i64()).unwrap_or(0);
            validate_calendar_day(&day, kind, minutes)?;
            conn.execute(
                "INSERT INTO calendar_days(day, layer, kind, minutes, label, import_id, year, source, import_day)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(day, layer) DO UPDATE SET kind = excluded.kind, minutes = excluded.minutes, label = excluded.label,
                   import_id = excluded.import_id, year = excluded.year, source = excluded.source, import_day = excluded.import_day",
                params![
                    day,
                    layer,
                    kind,
                    minutes,
                    opt_str(d, "label"),
                    opt_str(d, "importId"),
                    opt_i64(d, "year")?,
                    opt_str(d, "source"),
                    opt_str(d, "importDay"),
                ],
            )
            .map_err(map_db_error)?;
        }
        "calendar_weekly" => {
            let d = data_obj(w)?;
            let weekday = d
                .get("weekday")
                .and_then(|v| v.as_i64())
                .or_else(|| w.id.parse::<i64>().ok())
                .ok_or_else(|| err("VALIDATION_ERROR", "Не указан день недели"))?;
            let minutes = d.get("minutes").and_then(|v| v.as_i64()).unwrap_or(-1);
            validate_calendar_week(weekday, minutes)?;
            conn.execute(
                "INSERT INTO calendar_weekly(weekday, minutes) VALUES (?1, ?2)
                 ON CONFLICT(weekday) DO UPDATE SET minutes = excluded.minutes",
                params![weekday, minutes],
            )
            .map_err(map_db_error)?;
        }
        "calendar_import" => {
            let d = data_obj(w)?;
            let year = req_i64(d, "year")?;
            let country = req_str(d, "country")?;
            let source = req_str(d, "source")?;
            validate_calendar_import(year, country, source)?;
            conn.execute(
                "INSERT INTO calendar_imports(id, year, country, source, imported_at) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(id) DO UPDATE SET year = excluded.year, country = excluded.country, source = excluded.source, imported_at = excluded.imported_at",
                params![w.id, year, country, source, req_str(d, "importedAt")?],
            )
            .map_err(map_db_error)?;
        }
        "absence" => {
            let d = data_obj(w)?;
            match op {
                "upsert" => {
                    let start = req_str(d, "start")?;
                    let end = req_str(d, "end")?;
                    validate_absence_dates(start, end)?;
                    conn.execute(
                        "INSERT INTO absences(id, employee_id, type_id, start, end, comment) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                         ON CONFLICT(id) DO UPDATE SET employee_id = excluded.employee_id, type_id = excluded.type_id,
                           start = excluded.start, end = excluded.end, comment = excluded.comment",
                        params![
                            w.id,
                            req_str(d, "employeeId")?,
                            req_str(d, "typeId")?,
                            start,
                            end,
                            opt_str(d, "comment"),
                        ],
                    )
                    .map_err(map_db_error)?;
                }
                "delete" => {
                    conn.execute("DELETE FROM absences WHERE id = ?1", params![w.id]).map_err(map_db_error)?;
                }
                _ => return Err(err("INVALID_WRITE", "Операция не поддерживается для отсутствия")),
            }
        }
        "schedule_conflict" => {
            let d = data_obj(w)?;
            conn.execute(
                "INSERT INTO schedule_conflicts(id, cycle_id, day, reason, previous_minutes, resolved_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(id) DO UPDATE SET cycle_id = excluded.cycle_id, day = excluded.day, reason = excluded.reason,
                   previous_minutes = excluded.previous_minutes, resolved_at = excluded.resolved_at",
                params![
                    w.id,
                    req_str(d, "cycleId")?,
                    req_str(d, "day")?,
                    req_str(d, "reason")?,
                    opt_i64(d, "previousMinutes")?,
                    opt_str(d, "resolvedAt"),
                ],
            )
            .map_err(map_db_error)?;
        }
        "setting" => {
            let d = data_obj(w)?;
            conn.execute(
                "UPDATE workspace_settings SET
                   jira_base_url = COALESCE(?1, jira_base_url),
                   trash_retention_days = COALESCE(?2, trash_retention_days),
                   standard_workday_minutes = COALESCE(?3, standard_workday_minutes),
                   hide_children_of_discussed = COALESCE(?4, hide_children_of_discussed)
                 WHERE id = 1",
                params![
                    opt_str(d, "jiraBaseUrl"),
                    opt_i64(d, "trashRetentionDays")?,
                    opt_i64(d, "standardWorkdayMinutes")?,
                    match d.get("hideChildrenOfDiscussed") {
                        Some(Value::Bool(b)) => Some(if *b { 1 } else { 0 }),
                        _ => None,
                    },
                ],
            )
            .map_err(map_db_error)?;
        }
        other => {
            return Err(AppErrorDto {
                code: "INVALID_WRITE".into(),
                message: format!("Неизвестный тип записи: {other}"),
                field: Some("entity".into()),
                retryable: false,
            });
        }
    }
    Ok(())
}

/// Baseline (initial plan) is fixed once: validate all baseline writes of a
/// ChangeSet together before applying any write, so multiple periods of the
/// first placement are accepted while later changes are rejected.
fn validate_baseline_requests(conn: &Connection, writes: &[WriteDto]) -> Result<(), AppErrorDto> {
    let mut by_task: std::collections::BTreeMap<String, Vec<BaselineTuple>> = std::collections::BTreeMap::new();
    for w in writes {
        if w.entity != "baseline_period" || w.op != "upsert" {
            continue;
        }
        if let Some(data) = &w.data {
            if let (Some(task_id), Some(tuple)) = (data.get("taskId").and_then(|v| v.as_str()), baseline_tuple_from_json(data)) {
                by_task.entry(task_id.to_string()).or_default().push(tuple);
            }
        }
    }
    for (task_id, incoming) in &by_task {
        validate_baseline_immutable(conn, task_id, incoming)?;
    }
    Ok(())
}

/// Apply a ChangeSet atomically. Duplicate operationId with the same content
/// returns the previous result before revision checking.
pub fn apply_changes(conn: &mut Connection, input: &ApplyChangesInput) -> Result<ApplyChangesResult, AppErrorDto> {
    if input.operation_id.trim().is_empty() {
        return Err(err("INVALID_OPERATION", "Не указан идентификатор операции"));
    }
    if input.generation_id.trim().is_empty() {
        return Err(err("INVALID_OPERATION", "Не указано поколение данных"));
    }
    let digest = request_digest(input);

    let existing: Option<(String, String, i64)> = conn
        .query_row(
            "SELECT generation_id, request_digest, result_rev FROM operations WHERE id = ?1",
            params![input.operation_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(map_db_error)?;
    if let Some((gen, stored_digest, rev)) = existing {
        if gen == input.generation_id && stored_digest == digest {
            return Ok(ApplyChangesResult { operation_id: input.operation_id.clone(), generation_id: gen, rev });
        }
        if gen != input.generation_id {
            return Err(err("GENERATION_MISMATCH", "Поколение данных изменилось, обновите рабочее состояние"));
        }
        return Err(err("OPERATION_CONFLICT", "Идентификатор операции уже использован с другим содержимым"));
    }

    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(map_db_error)?;
    let (meta_gen, meta_rev, meta_day): (String, i64, String) = tx
        .query_row("SELECT generation_id, rev, as_of_day FROM meta WHERE id = 1", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .map_err(map_db_error)?;
    if meta_gen != input.generation_id {
        return Err(err("GENERATION_MISMATCH", "Поколение данных изменилось, обновите рабочее состояние"));
    }
    // Re-check operation inside the write transaction for concurrent retries.
    if let Some((gen, stored_digest, rev)) = tx
        .query_row(
            "SELECT generation_id, request_digest, result_rev FROM operations WHERE id = ?1",
            params![input.operation_id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)),
        )
        .optional()
        .map_err(map_db_error)?
    {
        if gen == input.generation_id && stored_digest == digest {
            tx.commit().map_err(map_db_error)?;
            return Ok(ApplyChangesResult { operation_id: input.operation_id.clone(), generation_id: gen, rev });
        }
        return Err(err("OPERATION_CONFLICT", "Идентификатор операции уже использован с другим содержимым"));
    }
    if meta_rev != input.expected_rev {
        return Err(retryable_err("STALE_REVISION", "Данные изменились в другом действии. Обновите форму и повторите сохранение."));
    }
    let new_rev = meta_rev + 1;

    validate_baseline_requests(&tx, &input.writes)?;
    // The imported calendar record creates the row the days refer to: it is
    // written first whatever the order of the incoming writes (review #04).
    for w in input.writes.iter().filter(|w| w.entity == "calendar_import") {
        apply_write(&tx, w)?;
    }
    // The meeting creates the row its notes and agenda items refer to (review #15).
    for w in input.writes.iter().filter(|w| w.entity == "meeting") {
        apply_write(&tx, w)?;
    }
    for w in input.writes.iter().filter(|w| w.entity != "calendar_import" && w.entity != "meeting") {
        apply_write(&tx, w)?;
    }

    let at = input.at.clone().unwrap_or_else(now_iso);
    let day = input.day.clone().unwrap_or(meta_day);
    for (index, ch) in input.changes.iter().enumerate() {
        let ordinal = (index + 1) as i64;
        let before = ch.before.as_ref().map(|v| serde_json::to_string(v).unwrap_or_else(|_| "null".into()));
        let after = ch.after.as_ref().map(|v| serde_json::to_string(v).unwrap_or_else(|_| "null".into()));
        tx.execute(
            "INSERT INTO events(id, operation_id, rev, ordinal, at, day, entity_kind, entity_id, type, before, after, meeting_id, comment)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                Uuid::new_v4().to_string(),
                input.operation_id,
                new_rev,
                ordinal,
                at,
                day,
                ch.entity_kind,
                ch.entity_id,
                ch.change_type,
                before,
                after,
                input.meeting_id,
                ch.comment,
            ],
        )
        .map_err(map_db_error)?;
    }

    tx.execute(
        "INSERT INTO operations(id, generation_id, request_digest, result_rev) VALUES (?1, ?2, ?3, ?4)",
        params![input.operation_id, input.generation_id, digest, new_rev],
    )
    .map_err(map_db_error)?;
    tx.execute("UPDATE meta SET rev = ?1 WHERE id = 1", params![new_rev]).map_err(map_db_error)?;
    tx.commit().map_err(map_db_error)?;

    Ok(ApplyChangesResult { operation_id: input.operation_id.clone(), generation_id: input.generation_id.clone(), rev: new_rev })
}
