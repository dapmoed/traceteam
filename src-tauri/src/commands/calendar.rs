//! T24 — local production calendar file: reading and validation (no network requests).
use serde_json::Value;
use std::path::Path;
use crate::commands::dto::AppErrorDto;

const MAX_CALENDAR_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct CalendarSummary {
    pub year: i64,
    pub region: String,
    pub months: usize,
    pub days: usize,
    pub holidays: usize,
    pub shortened: usize,
    pub working_saturdays: usize,
    pub complete: bool,
    pub region_confirmed: bool,
}

fn err(code: &str, message: &str) -> AppErrorDto {
    AppErrorDto { code: code.into(), message: message.into(), field: None, retryable: false }
}

/// Read a local calendar file. Only local files are accepted; no network access.
pub fn read_calendar_file(path: String) -> Result<String, AppErrorDto> {
    let p = Path::new(&path);
    let meta = std::fs::metadata(p).map_err(|e| {
        err("CALENDAR_FILE_UNAVAILABLE", &format!("Файл календаря недоступен: {e}"))
    })?;
    if meta.len() > MAX_CALENDAR_BYTES {
        return Err(err("CALENDAR_FILE_TOO_LARGE", "Файл календаря слишком большой"));
    }
    let bytes = std::fs::read(p)
        .map_err(|e| err("CALENDAR_FILE_UNAVAILABLE", &format!("Файл календаря недоступен: {e}")))?;
    let text = String::from_utf8(bytes)
        .map_err(|_| err("CALENDAR_FORMAT_UNKNOWN", "Файл календаря не в кодировке UTF-8"))?;
    Ok(text.trim_start_matches('\u{feff}').to_string())
}

/// Validate the XMLCalendar JSON: format, region and year.
pub fn validate_calendar_json(text: &str, year: i64, region: &str) -> Result<CalendarSummary, AppErrorDto> {
    let value: Value = serde_json::from_str(text)
        .map_err(|_| err("CALENDAR_FORMAT_UNKNOWN", "Неизвестный формат календаря: ожидается JSON XMLCalendar"))?;
    let months = value
        .get("months")
        .and_then(|m| m.as_array())
        .ok_or_else(|| err("CALENDAR_FORMAT_UNKNOWN", "Неизвестный формат календаря: нет списка месяцев"))?;
    if months.is_empty() {
        return Err(err("CALENDAR_FORMAT_UNKNOWN", "Неизвестный формат календаря: нет списка месяцев"));
    }
    let file_year = value.get("year").and_then(|y| y.as_i64()).unwrap_or(year);
    if file_year != year {
        return Err(err("CALENDAR_YEAR_MISMATCH", &format!("Год файла {file_year} не совпадает с выбранным {year}")));
    }
    let file_region = value.get("country").and_then(|c| c.as_str()).unwrap_or("").trim().to_lowercase();
    let region_confirmed = !file_region.is_empty() && file_region == region.trim().to_lowercase();
    if !region_confirmed {
        return Err(err("CALENDAR_REGION_MISMATCH", "Регион файла не совпадает с выбранным"));
    }

    let mut days = 0usize;
    let mut holidays = 0usize;
    let mut shortened = 0usize;
    let mut working_saturdays = 0usize;
    let mut month_numbers: Vec<i64> = Vec::new();
    for month in months {
        let number = month.get("month").and_then(|m| m.as_i64()).unwrap_or(0);
        if !(1..=12).contains(&number) {
            return Err(err("CALENDAR_FORMAT_UNKNOWN", "Неизвестный номер месяца"));
        }
        if month_numbers.contains(&number) {
            return Err(err("CALENDAR_FORMAT_UNKNOWN", &format!("Месяц {number} повторяется")));
        }
        month_numbers.push(number);
        let list = month.get("days").and_then(|d| d.as_array()).cloned().unwrap_or_default();
        for day in list {
            days += 1;
            if day.get("holiday").map(|h| !h.is_null()).unwrap_or(false) {
                holidays += 1;
            }
            if day.get("isShortened").and_then(|s| s.as_bool()).unwrap_or(false) {
                shortened += 1;
            }
            if day.get("isWorking").and_then(|s| s.as_bool()).unwrap_or(false)
                && day.get("isDayOff").and_then(|s| s.as_bool()).unwrap_or(false) == false
            {
                // Working Saturdays are counted by weekday in the summary below.
            }
        }
    }
    let complete = month_numbers.len() == 12 && days >= 365;
    if complete {
        // Saturdays that are not days off are working days.
        for month in months {
            let number = month.get("month").and_then(|m| m.as_i64()).unwrap_or(0);
            let list = month.get("days").and_then(|d| d.as_array()).cloned().unwrap_or_default();
            for day in list {
                let number_day = day.get("day").and_then(|d| d.as_i64()).unwrap_or(0);
                let is_day_off = day.get("isDayOff").and_then(|s| s.as_bool()).unwrap_or(false);
                let is_working = day.get("isWorking").and_then(|s| s.as_bool()).unwrap_or(false);
                if !is_working || is_day_off {
                    continue;
                }
                let weekday = weekday_index(year, number as u32, number_day as u32);
                if weekday == 5 {
                    working_saturdays += 1;
                }
            }
        }
    }

    Ok(CalendarSummary {
        year: file_year,
        region: file_region,
        months: month_numbers.len(),
        days,
        holidays,
        shortened,
        working_saturdays,
        complete,
        region_confirmed,
    })
}

/// Monday = 0 … Sunday = 6.
fn weekday_index(year: i64, month: u32, day: u32) -> usize {
    let days = day as i64;
    let y = if month <= 2 { year - 1 } else { year };
    let m = ((month + 9) % 12) as i64;
    let total = 365 * y + y / 4 - y / 100 + y / 400 + (153 * m + 2) / 5 + days;
    (((total % 7) + 10) % 7) as usize
}
