//! T28 — meeting record, final snapshot and its immutability.
use rusqlite::Connection;
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};
use traceteam_lib::db::migrate::{migrate_connection, MigrateOptions};
use traceteam_lib::db::transaction::{apply_changes, ApplyChangesInput, WriteDto};
use traceteam_lib::db::{open_connection, workspace::read_workspace};

static COUNTER: AtomicU64 = AtomicU64::new(0);

fn fresh(name: &str) -> (Connection, std::path::PathBuf) {
    let n = COUNTER.fetch_add(1, Ordering::SeqCst);
    let dir = std::env::temp_dir().join(format!("traceteam-meeting-{}-{}-{}", std::process::id(), n, name));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("workspace.db");
    let mut conn = open_connection(&path).unwrap();
    migrate_connection(&mut conn, Some(&path), &MigrateOptions::new("2026-12-09")).unwrap();
    (conn, path)
}

fn input(op_id: &str, rev: i64, generation: &str, writes: Vec<WriteDto>) -> ApplyChangesInput {
    ApplyChangesInput {
        operation_id: op_id.into(),
        generation_id: generation.into(),
        expected_rev: rev,
        meeting_id: Some("meeting-1".into()),
        writes,
        changes: vec![],
        at: None,
        day: None,
    }
}

fn meeting_write(snapshot: &str, ended: Option<&str>) -> WriteDto {
    WriteDto {
        entity: "meeting".into(),
        op: "upsert".into(),
        id: "meeting-1".into(),
        data: Some(json!({
            "startedAt": "2026-12-09T09:00:00Z",
            "endedAt": ended,
            "previousEnd": null,
            "stage": 2,
            "cursorId": null,
            "notes": "Итоги встречи",
            "finalSnapshotJson": snapshot,
        })),
    }
}

#[test]
fn t28_meeting_snapshot_is_stored_and_stays_unchanged() {
    let (mut conn, _path) = fresh("snapshot");
    let gen = read_workspace(&conn).unwrap().generation_id;
    let snapshot = json!({
        "id": "meeting-1",
        "date": "2026-12-09",
        "decisions": [{"taskId": "task-1", "discussed": true}],
        "statistics": {"parents": 3, "discussed": 1}
    })
    .to_string();

    apply_changes(&mut conn, &input("op-meeting", 0, &gen, vec![meeting_write(&snapshot, Some("2026-12-09T10:00:00Z"))])).unwrap();
    let ws = read_workspace(&conn).unwrap();
    let meeting = ws.meetings.iter().find(|m| m.get("id").and_then(|v| v.as_str()) == Some("meeting-1")).unwrap();
    let stored = meeting.get("finalSnapshotJson").and_then(|v| v.as_str()).unwrap();
    assert!(stored.contains("decisions"));
    assert_eq!(meeting.get("endedAt").and_then(|v| v.as_str()), Some("2026-12-09T10:00:00Z"));

    // The same snapshot is accepted again (a repeated export of the same meeting).
    apply_changes(&mut conn, &input("op-meeting-again", 1, &gen, vec![meeting_write(&snapshot, Some("2026-12-09T10:00:00Z"))])).unwrap();

    // A different snapshot of the same meeting is rejected.
    let changed = json!({"id": "meeting-1", "decisions": []}).to_string();
    let err = apply_changes(&mut conn, &input("op-meeting-changed", 2, &gen, vec![meeting_write(&changed, Some("2026-12-09T11:00:00Z"))])).unwrap_err();
    assert_eq!(err.code, "MEETING_FINALIZED");

    // The stored snapshot is still the first one.
    let ws = read_workspace(&conn).unwrap();
    let meeting = ws.meetings.iter().find(|m| m.get("id").and_then(|v| v.as_str()) == Some("meeting-1")).unwrap();
    let stored = meeting.get("finalSnapshotJson").and_then(|v| v.as_str()).unwrap();
    assert!(stored.contains("\"parents\":3"));
}

#[test]
fn t28_private_notes_are_not_part_of_the_meeting_record() {
    let (mut conn, _path) = fresh("private");
    let gen = read_workspace(&conn).unwrap().generation_id;
    let note = WriteDto {
        entity: "note".into(),
        op: "upsert".into(),
        id: "note-private".into(),
        data: Some(json!({
            "scope": "employee_private",
            "subjectId": "emp-1",
            "meetingId": null,
            "body": "ЛИЧНАЯ-СТРОКА",
            "createdAt": "2026-12-09T09:00:00Z",
            "updatedAt": "2026-12-09T09:00:00Z",
        })),
    };
    apply_changes(&mut conn, &input("op-note", 0, &gen, vec![note])).unwrap();
    let ws = read_workspace(&conn).unwrap();
    let stored = ws.notes.iter().find(|n| n.id == "note-private").unwrap();
    assert_eq!(stored.scope, "employee_private");
    assert!(stored.meeting_id.is_none());
    // The private note is not a part of the meeting.
    let meeting = ws.meetings.iter().find(|m| m.get("id").and_then(|v| v.as_str()) == Some("meeting-1"));
    assert!(meeting.is_none());
}
