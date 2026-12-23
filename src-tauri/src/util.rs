//! Small native utilities without extra dependencies.

pub fn now_iso() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    iso_from_epoch(secs)
}

pub fn iso_from_epoch(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let (h, mi, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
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

pub fn today_iso() -> String {
    now_iso()[0..10].to_string()
}

pub fn is_date_only(value: &str) -> bool {
    if value.len() != 10 {
        return false;
    }
    let bytes = value.as_bytes();
    if bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    let y: Result<i32, _> = value[0..4].parse();
    let m: Result<u32, _> = value[5..7].parse();
    let d: Result<u32, _> = value[8..10].parse();
    match (y, m, d) {
        (Ok(y), Ok(m), Ok(d)) => (1..=12).contains(&m) && d >= 1 && d <= days_in_month(y, m),
        _ => false,
    }
}

pub fn days_in_month(year: i32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

/// Calendar day arithmetic on YYYY-MM-DD strings (no milliseconds / 86400000 workday math).
pub fn add_days(day: &str, delta: i64) -> String {
    let y: i64 = day[0..4].parse().unwrap_or(1970);
    let m: i64 = day[5..7].parse().unwrap_or(1);
    let d: i64 = day[8..10].parse().unwrap_or(1);
    // civil_to_days
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = if y2 >= 0 { y2 } else { y2 - 399 } / 400;
    let yoe = y2 - era * 400;
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468 + delta;
    // days_to_civil
    let z = days + 719_468;
    let era2 = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe2 = z - era2 * 146_097;
    let yoe2 = (doe2 - doe2 / 1_460 + doe2 / 36_524 - doe2 / 146_096) / 365;
    let y3 = yoe2 + era2 * 400;
    let doy2 = doe2 - (365 * yoe2 + yoe2 / 4 - yoe2 / 100);
    let mp2 = (5 * doy2 + 2) / 153;
    let d3 = doy2 - (153 * mp2 + 2) / 5 + 1;
    let m3 = if mp2 < 10 { mp2 + 3 } else { mp2 - 9 };
    let year = if m3 <= 2 { y3 + 1 } else { y3 };
    format!("{year:04}-{m3:02}-{d3:02}")
}

pub fn weekday_index(day: &str) -> usize {
    // 1970-01-01 was Thursday (index 3 from Monday).
    let y: i64 = day[0..4].parse().unwrap_or(1970);
    let m: i64 = day[5..7].parse().unwrap_or(1);
    let d: i64 = day[8..10].parse().unwrap_or(1);
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = if y2 >= 0 { y2 } else { y2 - 399 } / 400;
    let yoe = y2 - era * 400;
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    (((days + 3) % 7 + 7) % 7) as usize
}
