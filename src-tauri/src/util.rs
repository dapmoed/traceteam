//! Small native utilities without extra dependencies.
//!
//! The working day of the main machine is its local calendar day. Events keep
//! UTC timestamps; only the day used by commands and reads is local.
use std::sync::{Arc, Mutex};

pub fn now_iso() -> String {
    iso_from_epoch(system_epoch() as u64)
}

pub fn system_epoch() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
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

/// The local calendar day of the UTC instant at the given offset.
pub fn local_day_from_epoch(epoch_secs: i64, offset_minutes: i32) -> String {
    let local = epoch_secs + i64::from(offset_minutes) * 60;
    let iso = iso_from_epoch(local.max(0) as u64);
    iso[0..10].to_string()
}

#[cfg(unix)]
fn system_local_today() -> String {
    // POSIX `struct tm` on 64-bit macOS/Linux. Only the date fields are read.
    #[allow(dead_code)]
    #[repr(C)]
    struct Tm {
        tm_sec: i32,
        tm_min: i32,
        tm_hour: i32,
        tm_mday: i32,
        tm_mon: i32,
        tm_year: i32,
        tm_wday: i32,
        tm_yday: i32,
        tm_isdst: i32,
        tm_gmtoff: i64,
        tm_zone: *const i8,
    }
    extern "C" {
        fn localtime_r(timep: *const i64, result: *mut Tm) -> *mut Tm;
    }
    let now = system_epoch();
    let mut tm = Tm {
        tm_sec: 0,
        tm_min: 0,
        tm_hour: 0,
        tm_mday: 0,
        tm_mon: 0,
        tm_year: 0,
        tm_wday: 0,
        tm_yday: 0,
        tm_isdst: 0,
        tm_gmtoff: 0,
        tm_zone: std::ptr::null(),
    };
    let ok = unsafe { !localtime_r(&now, &mut tm).is_null() };
    if !ok {
        return iso_from_epoch(now.max(0) as u64)[0..10].to_string();
    }
    format!("{:04}-{:02}-{:02}", tm.tm_year + 1900, tm.tm_mon + 1, tm.tm_mday)
}

#[cfg(windows)]
fn system_local_today() -> String {
    #[allow(dead_code)]
    #[repr(C)]
    struct SystemTime {
        w_year: u16,
        w_month: u16,
        w_day_of_week: u16,
        w_day: u16,
        w_hour: u16,
        w_minute: u16,
        w_second: u16,
        w_milliseconds: u16,
    }
    extern "system" {
        fn GetLocalTime(result: *mut SystemTime);
    }
    let mut time = SystemTime {
        w_year: 0,
        w_month: 0,
        w_day_of_week: 0,
        w_day: 0,
        w_hour: 0,
        w_minute: 0,
        w_second: 0,
        w_milliseconds: 0,
    };
    unsafe { GetLocalTime(&mut time) };
    format!("{:04}-{:02}-{:02}", time.w_year, time.w_month, time.w_day)
}

#[cfg(not(any(unix, windows)))]
fn system_local_today() -> String {
    iso_from_epoch(system_epoch().max(0) as u64)[0..10].to_string()
}

/// The clock of the main machine. Tests and controlled scenarios replace the
/// system time with a managed instant and UTC offset; events still use UTC.
#[derive(Clone)]
pub struct Clock {
    managed: Arc<Mutex<Option<(i64, i32)>>>,
}

impl Clock {
    pub fn system() -> Self {
        Self { managed: Arc::new(Mutex::new(None)) }
    }

    /// A managed clock: epoch seconds and the local UTC offset in minutes.
    pub fn managed(epoch_secs: i64, offset_minutes: i32) -> Self {
        Self { managed: Arc::new(Mutex::new(Some((epoch_secs, offset_minutes)))) }
    }

    pub fn set_managed(&self, epoch_secs: i64, offset_minutes: i32) {
        if let Ok(mut guard) = self.managed.lock() {
            *guard = Some((epoch_secs, offset_minutes));
        }
    }

    /// Moves the managed clock (sleep, missed days). The system clock is unaffected.
    pub fn advance(&self, seconds: i64) {
        if let Ok(mut guard) = self.managed.lock() {
            if let Some((epoch, offset)) = *guard {
                *guard = Some((epoch.saturating_add(seconds), offset));
            }
        }
    }

    pub fn now_epoch(&self) -> i64 {
        match self.managed.lock().ok().and_then(|guard| *guard) {
            Some((epoch, _)) => epoch,
            None => system_epoch(),
        }
    }

    /// UTC instant of the event timestamps (never the local day).
    pub fn now_iso(&self) -> String {
        iso_from_epoch(self.now_epoch().max(0) as u64)
    }

    /// Local calendar day of the main machine.
    pub fn today_local(&self) -> String {
        match self.managed.lock().ok().and_then(|guard| *guard) {
            Some((epoch, offset)) => local_day_from_epoch(epoch, offset),
            None => system_local_today(),
        }
    }
}

pub fn today_iso() -> String {
    Clock::system().today_local()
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
