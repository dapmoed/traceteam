//! T24 — reading and validating the local production calendar file (no network access).
use serde_json::Value;
use std::path::Path;
use traceteam_lib::commands::calendar::{read_calendar_file, validate_calendar_json, CalendarSummary};
use traceteam_lib::db::migrate::{migrate_connection, MigrateOptions};
use traceteam_lib::db::workspace::{read_workspace, sync_as_of_day};
use traceteam_lib::util::Clock;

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

fn temp_calendar_dir(tag: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("traceteam-calendar-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn t03_review_migrate_updates_the_working_day_of_an_existing_database() {
    let dir = temp_calendar_dir("day");
    let db_path = dir.join("traceteam.db");
    let mut conn = traceteam_lib::db::open_connection(&db_path).unwrap();
    migrate_connection(&mut conn, Some(&db_path), &MigrateOptions::new("2026-01-12")).unwrap();
    let first = read_workspace(&conn).unwrap();
    assert_eq!(first.as_of_day, "2026-01-12");
    let first_rev = first.rev;

    // The next day the application is opened again on the same database.
    migrate_connection(&mut conn, Some(&db_path), &MigrateOptions::new("2026-01-13")).unwrap();
    let second = read_workspace(&conn).unwrap();
    assert_eq!(second.as_of_day, "2026-01-13");
    // The change of the working day is a new revision for the client (C6).
    assert_eq!(second.rev, first_rev + 1);

    drop(conn);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t03_review_clock_gives_the_local_day_and_keeps_utc_timestamps() {
    // 2026-01-12 21:00 UTC is 2026-01-13 02:00 in UTC+5 (Yekaterinburg).
    let clock = Clock::managed(1_768_251_600, 300);
    assert_eq!(clock.today_local(), "2026-01-13");
    assert_eq!(clock.now_iso(), "2026-01-12T21:00:00Z");

    // The next midnight, then a sleep through three days.
    clock.advance(24 * 60 * 60);
    assert_eq!(clock.today_local(), "2026-01-14");
    clock.advance(3 * 24 * 60 * 60);
    assert_eq!(clock.today_local(), "2026-01-17");
    // The UTC instant of the events keeps moving independently of the local day.
    assert!(clock.now_iso().starts_with("2026-01-16T21:00:00"));
}

#[test]
fn t03_review_sync_as_of_day_bumps_the_revision_and_keeps_old_events() {
    let dir = temp_calendar_dir("sync-day");
    let db_path = dir.join("traceteam.db");
    let mut conn = traceteam_lib::db::open_connection(&db_path).unwrap();
    migrate_connection(&mut conn, Some(&db_path), &MigrateOptions::new("2026-01-12")).unwrap();
    conn.execute(
        "INSERT INTO events(id, operation_id, rev, ordinal, at, day, entity_kind, entity_id, type, before, after, meeting_id, comment)
         VALUES ('ev-old', 'op-old', 0, 1, '2026-01-12T18:30:00Z', '2026-01-12', 'task', 't-1', 'created', NULL, NULL, NULL, NULL)",
        [],
    )
    .unwrap();
    let before = read_workspace(&conn).unwrap();
    assert_eq!(before.as_of_day, "2026-01-12");

    // The same day does not change the revision.
    assert!(!sync_as_of_day(&conn, "2026-01-12").unwrap());
    assert_eq!(read_workspace(&conn).unwrap().rev, before.rev);

    // The new local day is a new revision for the clients (C6).
    assert!(sync_as_of_day(&conn, "2026-01-13").unwrap());
    let after = read_workspace(&conn).unwrap();
    assert_eq!(after.as_of_day, "2026-01-13");
    assert_eq!(after.rev, before.rev + 1);
    assert!(after.events.iter().any(|e| e["id"] == "ev-old"
        && e["at"] == "2026-01-12T18:30:00Z"
        && e["day"] == "2026-01-12"));

    // Repeating the sync on the same day changes nothing.
    assert!(!sync_as_of_day(&conn, "2026-01-13").unwrap());
    assert_eq!(read_workspace(&conn).unwrap().rev, after.rev);
    // A malformed day is rejected instead of being written.
    let error = sync_as_of_day(&conn, "13.01.2026").unwrap_err();
    assert_eq!(error.code, "INVALID_DAY");

    drop(conn);
    let _ = std::fs::remove_dir_all(&dir);
}

mod a4_review {
    use super::*;
    use serde_json::json;
    use traceteam_lib::commands::calendar::{calendar_source_url, load_calendar_source};
    use traceteam_lib::db::transaction::{apply_changes, ApplyChangesInput, ChangeDto, WriteDto};

    fn fresh(tag: &str) -> (rusqlite::Connection, std::path::PathBuf) {
        let dir = temp_calendar_dir(tag);
        let path = dir.join("traceteam.db");
        let mut conn = traceteam_lib::db::open_connection(&path).unwrap();
        migrate_connection(&mut conn, Some(&path), &MigrateOptions::new("2026-01-12")).unwrap();
        (conn, path)
    }

    fn import_write(import_id: &str, year: i64, imported_at: &str) -> WriteDto {
        WriteDto {
            entity: "calendar_import".into(),
            op: "upsert".into(),
            id: import_id.into(),
            data: Some(json!({
                "id": import_id,
                "year": year,
                "country": "ru",
                "source": "xmlcalendar.ru",
                "country_code": "ru",
                "importedAt": imported_at
            })),
        }
    }

    fn day_write(day: &str, import_id: &str, year: i64) -> WriteDto {
        WriteDto {
            entity: "calendar_day".into(),
            op: "upsert".into(),
            id: day.into(),
            data: Some(json!({
                "day": day,
                "layer": "import",
                "kind": "holiday",
                "minutes": 0,
                "label": "Новогодние каникулы",
                "year": year,
                "source": "xmlcalendar.ru",
                "importId": import_id,
                "importDay": day
            })),
        }
    }

    fn input(
        gen_id: &str,
        rev: i64,
        op: &str,
        writes: Vec<WriteDto>,
    ) -> ApplyChangesInput {
        ApplyChangesInput {
            operation_id: op.into(),
            generation_id: gen_id.into(),
            expected_rev: rev,
            meeting_id: None,
            writes,
            changes: vec![ChangeDto {
                entity_kind: "calendar_import".into(),
                entity_id: "import-1".into(),
                change_type: "created".into(),
                before: None,
                after: Some(json!({"year": 2026})),
                comment: None,
            }],
            at: Some("2026-01-12T08:00:00Z".into()),
            day: Some("2026-01-12".into()),
        }
    }

    #[test]
    fn t04_review_import_writes_days_before_the_import_record_and_rolls_back_a_bad_day() {
        let (mut conn, path) = fresh("a4-order");
        let ws = read_workspace(&conn).unwrap();
        assert_eq!(ws.rev, 0);

        // The original TypeScript order: days go before their calendar_import row.
        // Foreign keys are enabled, so the transaction must still succeed.
        let first = input(
            &ws.generation_id,
            0,
            "op-import-1",
            vec![
                day_write("2026-01-01", "import-1", 2026),
                day_write("2026-01-02", "import-1", 2026),
                import_write("import-1", 2026, "2026-01-12T08:00:00Z"),
            ],
        );
        let applied = apply_changes(&mut conn, &first).expect("ordered import");
        assert_eq!(applied.rev, 1);
        let after = read_workspace(&conn).unwrap();
        assert_eq!(after.calendar_imports.len(), 1);
        assert_eq!(after.calendar_imports[0]["year"], 2026);
        assert!(after.calendar.imports.contains_key("2026-01-01"));
        assert!(after.calendar.imports.contains_key("2026-01-02"));

        // One invalid row rejects the whole ChangeSet: the import record and the
        // valid day of the same request must not be stored (review #04).
        let mut bad_day = day_write("2026-01-03", "import-2", 2026);
        bad_day.data = Some(json!({
            "day": "2026-01-03",
            "layer": "import",
            "kind": "unknown_kind",
            "minutes": 0,
            "label": null,
            "year": 2026,
            "source": "xmlcalendar.ru",
            "importId": "import-2",
            "importDay": "2026-01-03"
        }));
        let broken = input(
            &ws.generation_id,
            1,
            "op-import-2",
            vec![
                day_write("2026-01-04", "import-2", 2026),
                import_write("import-2", 2026, "2026-01-12T09:00:00Z"),
                bad_day,
            ],
        );
        let error = apply_changes(&mut conn, &broken).unwrap_err();
        assert_eq!(error.code, "VALIDATION_ERROR");
        let unchanged = read_workspace(&conn).unwrap();
        assert_eq!(unchanged.rev, 1);
        assert_eq!(unchanged.calendar_imports.len(), 1);
        assert!(!unchanged.calendar.imports.contains_key("2026-01-03"));
        assert!(!unchanged.calendar.imports.contains_key("2026-01-04"));

        drop(conn);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn t04_review_reimport_replaces_only_the_import_layer_of_the_year_and_keeps_overrides() {
        let (mut conn, path) = fresh("a4-reimport");
        let ws = read_workspace(&conn).unwrap();
        let first = input(
            &ws.generation_id,
            0,
            "op-import-1",
            vec![
                import_write("import-1", 2026, "2026-01-12T08:00:00Z"),
                day_write("2026-01-01", "import-1", 2026),
                day_write("2026-01-02", "import-1", 2026),
            ],
        );
        apply_changes(&mut conn, &first).unwrap();
        // A manual correction on January 1 keeps its own layer.
        let ws = read_workspace(&conn).unwrap();
        let override_write = WriteDto {
            entity: "calendar_day".into(),
            op: "upsert".into(),
            id: "2026-01-01".into(),
            data: Some(json!({
                "day": "2026-01-01",
                "layer": "override",
                "kind": "workday",
                "minutes": 480,
                "label": "Рабочий день по решению команды"
            })),
        };
        let manual = input(&ws.generation_id, ws.rev, "op-override", vec![override_write]);
        apply_changes(&mut conn, &manual).unwrap();

        // The second version of the year no longer contains January 1: its import
        // day is deleted while the manual override remains. January 3 is added.
        let ws = read_workspace(&conn).unwrap();
        let second = input(
            &ws.generation_id,
            ws.rev,
            "op-import-2",
            vec![
                import_write("import-2", 2026, "2026-01-12T10:00:00Z"),
                WriteDto {
                    entity: "calendar_day".into(),
                    op: "delete".into(),
                    id: "2026-01-01".into(),
                    data: Some(json!({"day": "2026-01-01", "layer": "import"})),
                },
                day_write("2026-01-03", "import-2", 2026),
            ],
        );
        apply_changes(&mut conn, &second).unwrap();
        let after = read_workspace(&conn).unwrap();
        assert!(!after.calendar.imports.contains_key("2026-01-01"));
        assert!(after.calendar.imports.contains_key("2026-01-02"));
        assert!(after.calendar.imports.contains_key("2026-01-03"));
        assert_eq!(after.calendar.overrides.get("2026-01-01").unwrap().kind, "workday");
        // Both imports stay in the history; the year layer was replaced.
        assert_eq!(after.calendar_imports.len(), 2);

        drop(conn);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn t24_review_calendar_weekly_is_validated_and_updated() {
        let (mut conn, path) = fresh("a4-week");
        let ws = read_workspace(&conn).unwrap();
        let update = input(
            &ws.generation_id,
            0,
            "op-week",
            vec![WriteDto {
                entity: "calendar_weekly".into(),
                op: "upsert".into(),
                id: "5".into(),
                data: Some(json!({"weekday": 5, "minutes": 240})),
            }],
        );
        apply_changes(&mut conn, &update).unwrap();
        let after = read_workspace(&conn).unwrap();
        assert_eq!(after.calendar.weekly_minutes[5], 240);
        assert_eq!(after.calendar.weekly_minutes[0], 480);

        let bad = input(
            &after.generation_id,
            after.rev,
            "op-week-bad",
            vec![WriteDto {
                entity: "calendar_weekly".into(),
                op: "upsert".into(),
                id: "7".into(),
                data: Some(json!({"weekday": 7, "minutes": 480})),
            }],
        );
        assert_eq!(apply_changes(&mut conn, &bad).unwrap_err().code, "VALIDATION_ERROR");
        assert_eq!(read_workspace(&conn).unwrap().rev, after.rev);

        let negative = input(
            &after.generation_id,
            after.rev,
            "op-week-negative",
            vec![WriteDto {
                entity: "calendar_weekly".into(),
                op: "upsert".into(),
                id: "1".into(),
                data: Some(json!({"weekday": 1, "minutes": -1})),
            }],
        );
        assert_eq!(apply_changes(&mut conn, &negative).unwrap_err().code, "VALIDATION_ERROR");

        drop(conn);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn t25_review_calendar_source_url_is_approved_and_years_are_checked() {
        assert_eq!(
            calendar_source_url(2026).unwrap(),
            "https://xmlcalendar.ru/data/ru/2026/calendar.json"
        );
        assert_eq!(calendar_source_url(1999).unwrap_err().code, "CALENDAR_YEAR_INVALID");
        // Invalid years never reach the network.
        assert_eq!(load_calendar_source(2101).unwrap_err().code, "CALENDAR_YEAR_INVALID");
    }
}
