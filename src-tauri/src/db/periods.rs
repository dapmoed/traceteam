//! Period and baseline validation (T15, C2/C5.2).
use rusqlite::{params, Connection};
use serde_json::Value;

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

/// Basic period invariants: valid inclusive dates, positive work days, non-negative gap.
pub fn validate_period_values(start: &str, end: &str, work_days: i64, gap_before: i64) -> Result<(), AppErrorDto> {
    if !is_date_only(start) || !is_date_only(end) {
        return Err(err("INVALID_PERIOD", "Некорректные даты периода"));
    }
    if start > end {
        return Err(err("INVALID_PERIOD", "Период должен содержать хотя бы один рабочий день"));
    }
    if work_days <= 0 {
        return Err(err("INVALID_PERIOD", "Период должен содержать хотя бы один рабочий день"));
    }
    if gap_before < 0 {
        return Err(err("INVALID_PERIOD", "Промежуток не может быть отрицательным"));
    }
    Ok(())
}

fn json_i64(v: &Value, key: &str) -> Option<i64> {
    v.get(key).and_then(|x| x.as_i64())
}

fn json_str<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(|x| x.as_str())
}

/// Validates the full ordered set of periods of one cycle: unique ids, first gap 0,
/// no overlap and no shared boundary day (dates are inclusive).
pub fn validate_cycle_periods(periods: &[Value]) -> Result<(), AppErrorDto> {
    let mut parsed: Vec<(String, String, String, i64, i64)> = Vec::with_capacity(periods.len());
    for p in periods {
        let id = json_str(p, "id").ok_or_else(|| err("INVALID_PERIOD", "Период без идентификатора"))?.to_string();
        let start = json_str(p, "start").ok_or_else(|| err("INVALID_PERIOD", "Некорректные даты периода"))?.to_string();
        let end = json_str(p, "end").ok_or_else(|| err("INVALID_PERIOD", "Некорректные даты периода"))?.to_string();
        let work_days = json_i64(p, "workDays").unwrap_or(0);
        let gap_before = json_i64(p, "gapBefore").unwrap_or(0);
        validate_period_values(&start, &end, work_days, gap_before)?;
        parsed.push((start, end, id, work_days, gap_before));
    }
    parsed.sort_by(|a, b| (&a.0, &a.1, &a.2).cmp(&(&b.0, &b.1, &b.2)));
    let mut ids = std::collections::HashSet::new();
    for (i, (start, end, id, _, gap_before)) in parsed.iter().enumerate() {
        if !ids.insert(id.clone()) {
            return Err(err("INVALID_PERIOD", "Периоды имеют одинаковый идентификатор"));
        }
        if i == 0 && *gap_before != 0 {
            return Err(err("INVALID_PERIOD", "У первого периода промежуток должен быть равен нулю"));
        }
        if i > 0 {
            let prev_end = &parsed[i - 1].1;
            // Inclusive dates: equal boundary day belongs to both periods
            if start <= prev_end {
                return Err(err(
                    "PERIOD_OVERLAP",
                    "Периоды одной работы не должны пересекаться или иметь общий граничный день",
                ));
            }
        }
        let _ = end;
    }
    Ok(())
}

/// Validates a single period upsert against other periods of the same cycle.
pub fn validate_period_write(
    conn: &Connection,
    period_id: &str,
    cycle_id: &str,
    start: &str,
    end: &str,
    work_days: i64,
    gap_before: i64,
) -> Result<(), AppErrorDto> {
    validate_period_values(start, end, work_days, gap_before)?;
    let mut stmt = conn
        .prepare("SELECT id, start, end FROM periods WHERE cycle_id = ?1 AND id != ?2")
        .map_err(|e| err("WRITE_FAILED", &e.to_string()))?;
    let rows: Vec<(String, String, String)> = stmt
        .query_map(params![cycle_id, period_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .map_err(|e| err("WRITE_FAILED", &e.to_string()))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| err("WRITE_FAILED", &e.to_string()))?;
    let becomes_first = rows.iter().all(|(_, other_start, _)| start <= other_start.as_str());
    if rows.is_empty() && gap_before != 0 {
        return Err(err("INVALID_PERIOD", "У первого периода промежуток должен быть равен нулю"));
    }
    if becomes_first && gap_before != 0 {
        return Err(err("INVALID_PERIOD", "У первого периода промежуток должен быть равен нулю"));
    }
    for (other_id, other_start, other_end) in &rows {
        let _ = other_id;
        if start <= other_end.as_str() && end >= other_start.as_str() {
            return Err(err(
                "PERIOD_OVERLAP",
                "Периоды одной работы не должны пересекаться или иметь общий граничный день",
            ));
        }
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BaselineTuple {
    pub employee_id: String,
    pub start: String,
    pub end: String,
    pub work_days: i64,
    pub gap_before: i64,
}

fn sort_baseline(rows: &mut [BaselineTuple]) {
    rows.sort_by(|a, b| {
        (&a.start, &a.end, &a.employee_id, a.work_days, a.gap_before).cmp(&(
            &b.start,
            &b.end,
            &b.employee_id,
            b.work_days,
            b.gap_before,
        ))
    });
}

/// The initial plan (baseline) is fixed once at first placement: a later write
/// may only repeat the identical set of baseline periods, never change it.
pub fn validate_baseline_immutable(
    conn: &Connection,
    task_id: &str,
    incoming: &[BaselineTuple],
) -> Result<(), AppErrorDto> {
    let mut stmt = conn
        .prepare("SELECT employee_id, start, end, work_days, gap_before FROM baseline_periods WHERE task_id = ?1 ORDER BY id")
        .map_err(|e| err("WRITE_FAILED", &e.to_string()))?;
    let mut existing: Vec<BaselineTuple> = stmt
        .query_map(params![task_id], |r| {
            Ok(BaselineTuple {
                employee_id: r.get(0)?,
                start: r.get(1)?,
                end: r.get(2)?,
                work_days: r.get(3)?,
                gap_before: r.get(4)?,
            })
        })
        .map_err(|e| err("WRITE_FAILED", &e.to_string()))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| err("WRITE_FAILED", &e.to_string()))?;
    if existing.is_empty() {
        return Ok(());
    }
    let mut incoming_sorted = incoming.to_vec();
    sort_baseline(&mut existing);
    sort_baseline(&mut incoming_sorted);
    if existing != incoming_sorted {
        return Err(err(
            "BASELINE_IMMUTABLE",
            "Первоначальный план уже зафиксирован и не может быть изменён",
        ));
    }
    Ok(())
}

/// Extract a baseline tuple from a baseline_period write payload.
pub fn baseline_tuple_from_json(data: &Value) -> Option<BaselineTuple> {
    Some(BaselineTuple {
        employee_id: json_str(data, "employeeId")?.to_string(),
        start: json_str(data, "start")?.to_string(),
        end: json_str(data, "end")?.to_string(),
        work_days: json_i64(data, "workDays").unwrap_or(1),
        gap_before: json_i64(data, "gapBefore").unwrap_or(0),
    })
}
