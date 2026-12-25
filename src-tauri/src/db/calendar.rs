//! Calendar day and absence validation helpers (C5.1, T10/T11/T24).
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

pub const DAY_KINDS: [&str; 5] = ["workday", "weekend", "holiday", "short", "working_weekend"];

pub fn validate_day_kind(kind: &str) -> Result<(), AppErrorDto> {
    if !DAY_KINDS.contains(&kind) {
        return Err(err("VALIDATION_ERROR", "Некорректный вид календарного дня"));
    }
    Ok(())
}

pub fn validate_calendar_day(day: &str, kind: &str, minutes: i64) -> Result<(), AppErrorDto> {
    if !is_date_only(day) {
        return Err(err("VALIDATION_ERROR", "Некорректная дата календаря"));
    }
    validate_day_kind(kind)?;
    if !(0..=24 * 60).contains(&minutes) {
        return Err(err("VALIDATION_ERROR", "Некорректная длительность рабочего дня"));
    }
    Ok(())
}

pub fn validate_calendar_import(year: i64, country: &str, source: &str) -> Result<(), AppErrorDto> {
    if !(1900..=2200).contains(&year) {
        return Err(err("VALIDATION_ERROR", "Некорректный год календаря"));
    }
    if country.trim().is_empty() || source.trim().is_empty() {
        return Err(err("VALIDATION_ERROR", "Не указан источник календаря"));
    }
    Ok(())
}

pub fn validate_calendar_week(weekday: i64, minutes: i64) -> Result<(), AppErrorDto> {
    if !(0..=6).contains(&weekday) {
        return Err(err("VALIDATION_ERROR", "Некорректный день недели"));
    }
    if !(0..=24 * 60).contains(&minutes) {
        return Err(err("VALIDATION_ERROR", "Некорректная длительность рабочего дня"));
    }
    Ok(())
}

pub fn validate_absence_dates(start: &str, end: &str) -> Result<(), AppErrorDto> {
    if !is_date_only(start) || !is_date_only(end) {
        return Err(err("VALIDATION_ERROR", "Некорректные даты отсутствия"));
    }
    if start > end {
        return Err(err("VALIDATION_ERROR", "Дата начала отсутствия позже даты окончания"));
    }
    Ok(())
}

/// C5.1: shortened day capacity is standard − 60, never above it.
pub fn effective_minutes(kind: &str, minutes: i64, weekly_standard: i64) -> i64 {
    match kind {
        "weekend" | "holiday" => 0,
        "short" => {
            let standard = if weekly_standard > 0 { weekly_standard } else { 480 };
            let by_rule = (standard - 60).max(0);
            if minutes > 0 {
                minutes.min(by_rule)
            } else {
                by_rule
            }
        }
        _ => minutes.max(0),
    }
}
