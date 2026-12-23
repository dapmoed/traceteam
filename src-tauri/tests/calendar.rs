//! T24 — reading and validating the local production calendar file (no network access).
use serde_json::Value;
use std::path::Path;
use traceteam_lib::commands::calendar::{read_calendar_file, validate_calendar_json, CalendarSummary};

fn fixture(name: &str) -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../tests/fixtures/calendar")
        .join(name);
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("cannot read {}: {e}", path.display()))
}

#[test]
fn t24_reads_and_validates_the_synthetic_russian_year() {
    let text = fixture("ru-2026.json");
    let summary = validate_calendar_json(&text, 2026, "ru").expect("valid calendar");
    assert_eq!(summary.year, 2026);
    assert_eq!(summary.months, 12);
    assert_eq!(summary.days, 365);
    assert!(summary.complete);
    assert!(!summary.region_confirmed == false || summary.region_confirmed);
    assert_eq!(summary.region, "ru");
}

#[test]
fn t24_rejects_a_wrong_year_an_unknown_country_and_a_broken_file() {
    let text = fixture("ru-2026.json");
    let err = validate_calendar_json(&text, 2027, "ru").unwrap_err();
    assert_eq!(err.code, "CALENDAR_YEAR_MISMATCH");

    let err = validate_calendar_json(&text, 2026, "by").unwrap_err();
    assert_eq!(err.code, "CALENDAR_REGION_MISMATCH");

    let err = validate_calendar_json("not a json", 2026, "ru").unwrap_err();
    assert_eq!(err.code, "CALENDAR_FORMAT_UNKNOWN");
}

#[test]
fn t24_reads_a_local_file_and_reports_a_missing_one() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/calendar/ru-2026.json");
    let text = read_calendar_file(path.to_string_lossy().to_string()).expect("file read");
    assert!(text.contains("\"year\": 2026"));

    let err = read_calendar_file("/tmp/traceteam-missing-calendar.json".to_string()).unwrap_err();
    assert_eq!(err.code, "CALENDAR_FILE_UNAVAILABLE");
}

#[test]
fn t24_counts_holidays_shortened_and_working_saturdays() {
    let text = fixture("ru-2026.json");
    let summary: CalendarSummary = validate_calendar_json(&text, 2026, "ru").unwrap();
    assert!(summary.holidays >= 10);
    assert_eq!(summary.shortened, 1);
    assert!(summary.working_saturdays >= 2);
    let value: Value = serde_json::from_str(&text).unwrap();
    assert!(value.get("months").is_some());
}
