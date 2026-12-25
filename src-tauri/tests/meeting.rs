//! T28 — meeting record, final snapshot and its immutability.
use rusqlite::Connection;
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};
use traceteam_lib::db::migrate::{apply_single_migration_for_tests, migrate_connection, MigrateOptions};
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

fn draft_write(id: &str, stage: i64, cursor: Option<&str>, notes: &str) -> WriteDto {
    WriteDto {
        entity: "meeting".into(),
        op: "upsert".into(),
        id: id.into(),
        data: Some(json!({
            "startedAt": "2026-12-09T09:00:00Z",
            "endedAt": null,
            "previousEnd": null,
            "stage": stage,
            "cursorId": cursor,
            "notes": notes,
            "finalSnapshotJson": null,
        })),
    }
}

fn agenda_write(meeting_id: &str, subject_id: &str, position: i64, discussed_at: Option<&str>) -> WriteDto {
    WriteDto {
        entity: "agenda_item".into(),
        op: "upsert".into(),
        id: format!("{}:1:task:{}", meeting_id, subject_id),
        data: Some(json!({
            "meetingId": meeting_id,
            "stage": 1,
            "subjectKind": "task",
            "subjectId": subject_id,
            "position": position,
            "discussedAt": discussed_at,
            "skippedReason": null,
        })),
    }
}

fn finalized_write(id: &str, snapshot: &str, notes: &str) -> WriteDto {
    WriteDto {
        entity: "meeting".into(),
        op: "upsert".into(),
        id: id.into(),
        data: Some(json!({
            "startedAt": "2026-12-09T09:00:00Z",
            "endedAt": "2026-12-09T10:00:00Z",
            "previousEnd": null,
            "stage": 2,
            "cursorId": null,
            "notes": notes,
            "finalSnapshotJson": snapshot,
        })),
    }
}

fn note_write(id: &str, meeting_id: &str, body: &str, updated_at: &str) -> WriteDto {
    WriteDto {
        entity: "note".into(),
        op: "upsert".into(),
        id: id.into(),
        data: Some(json!({
            "scope": "meeting",
            "subjectId": meeting_id,
            "meetingId": meeting_id,
            "body": body,
            "createdAt": "2026-12-09T09:00:00Z",
            "updatedAt": updated_at,
        })),
    }
}

#[test]
fn t14_15_draft_meeting_is_created_before_notes_and_keeps_one_note() {
    let (mut conn, path) = fresh("draft");
    let gen = read_workspace(&conn).unwrap().generation_id;

    // Review #15: a note referring to a meeting that does not exist is refused by the FK.
    let err = apply_changes(
        &mut conn,
        &input("op-note-before-meeting", 0, &gen, vec![note_write("note-meeting", "meeting-draft", "Первая", "2026-12-09T09:05:00Z")]),
    )
    .unwrap_err();
    assert_eq!(err.code, "FOREIGN_KEY_VIOLATION");
    assert!(read_workspace(&conn).unwrap().notes.is_empty());

    // The draft meeting is created first; the stage, position, marks and text are stored.
    let gen = read_workspace(&conn).unwrap().generation_id;
    apply_changes(
        &mut conn,
        &input(
            "op-draft",
            0,
            &gen,
            vec![
                draft_write("meeting-draft", 2, Some("task-125"), "Вторая версия"),
                agenda_write("meeting-draft", "task-125", 0, Some("2026-12-09T09:03:00Z")),
                agenda_write("meeting-draft", "task-126", 1, None),
                note_write("note-meeting", "meeting-draft", "Вторая версия", "2026-12-09T09:04:00Z"),
            ],
        ),
    )
    .unwrap();

    // Two edits of the same note with a stable id leave one row with the last text.
    apply_changes(
        &mut conn,
        &input("op-note-1", 1, &gen, vec![note_write("note-meeting", "meeting-draft", "Первая версия", "2026-12-09T09:05:00Z")]),
    )
    .unwrap();
    apply_changes(
        &mut conn,
        &input("op-note-2", 2, &gen, vec![note_write("note-meeting", "meeting-draft", "Вторая версия", "2026-12-09T09:06:00Z")]),
    )
    .unwrap();

    let rows: i64 = conn.query_row("SELECT COUNT(*) FROM notes WHERE meeting_id = 'meeting-draft'", [], |r| r.get(0)).unwrap();
    assert_eq!(rows, 1);
    let body: String = conn.query_row("SELECT body FROM notes WHERE id = 'note-meeting'", [], |r| r.get(0)).unwrap();
    assert_eq!(body, "Вторая версия");

    // Reopen the database: the draft is restored with its stage, position, mark and text.
    drop(conn);
    let conn = open_connection(&path).unwrap();
    let ws = read_workspace(&conn).unwrap();
    let meeting = ws.meetings.iter().find(|m| m.get("id").and_then(|v| v.as_str()) == Some("meeting-draft")).unwrap();
    assert_eq!(meeting.get("stage").and_then(|v| v.as_i64()), Some(2));
    assert_eq!(meeting.get("cursorId").and_then(|v| v.as_str()), Some("task-125"));
    assert_eq!(meeting.get("notes").and_then(|v| v.as_str()), Some("Вторая версия"));
    assert!(meeting.get("endedAt").and_then(|v| v.as_str()).is_none());
    let items = ws.agenda_items.iter().filter(|a| a.get("meetingId").and_then(|v| v.as_str()) == Some("meeting-draft")).collect::<Vec<_>>();
    assert_eq!(items.len(), 2);
    let marked = items.iter().find(|a| a.get("subjectId").and_then(|v| v.as_str()) == Some("task-125")).unwrap();
    assert!(marked.get("discussedAt").and_then(|v| v.as_str()).is_some());
    let unmarked = items.iter().find(|a| a.get("subjectId").and_then(|v| v.as_str()) == Some("task-126")).unwrap();
    assert!(unmarked.get("discussedAt").and_then(|v| v.as_str()).is_none());
    assert_eq!(ws.notes.iter().filter(|n| n.meeting_id.as_deref() == Some("meeting-draft")).count(), 1);
}

#[test]
fn t15_review_meeting_is_created_before_its_dependent_rows_in_one_change_set() {
    let (mut conn, _path) = fresh("order");
    let gen = read_workspace(&conn).unwrap().generation_id;
    // The incoming order puts dependent rows before the meeting: the transaction
    // creates the meeting first, otherwise the foreign keys would reject the write.
    let writes = vec![
        note_write("note-order", "meeting-order", "Текст заметки", "2026-12-09T09:05:00Z"),
        agenda_write("meeting-order", "task-125", 0, Some("2026-12-09T09:03:00Z")),
        draft_write("meeting-order", 1, None, "Текст заметки"),
    ];
    apply_changes(&mut conn, &input("op-order", 0, &gen, writes)).unwrap();
    let ws = read_workspace(&conn).unwrap();
    assert!(ws.meetings.iter().any(|m| m.get("id").and_then(|v| v.as_str()) == Some("meeting-order")));
    assert!(ws.agenda_items.iter().any(|a| a.get("meetingId").and_then(|v| v.as_str()) == Some("meeting-order")));
    assert!(ws.notes.iter().any(|n| n.id == "note-order" && n.meeting_id.as_deref() == Some("meeting-order")));
}

#[test]
fn t16_meetings_of_one_day_have_unique_ids_and_finished_snapshots_are_immutable() {
    let (mut conn, _path) = fresh("unique");
    let gen = read_workspace(&conn).unwrap().generation_id;
    let snapshot_a = json!({"id": "meeting-a", "date": "2026-12-09", "decisions": [{"taskId": "task-1"}]}).to_string();
    let snapshot_b = json!({"id": "meeting-b", "date": "2026-12-09", "decisions": []}).to_string();

    // Two meetings of the same day have different ids.
    apply_changes(
        &mut conn,
        &input("op-a", 0, &gen, vec![finalized_write("meeting-a", &snapshot_a, "Первая")]),
    )
    .unwrap();
    apply_changes(
        &mut conn,
        &input(
            "op-b",
            1,
            &gen,
            vec![
                draft_write("meeting-b", 2, None, "Вторая"),
                note_write("note-b", "meeting-b", "Вторая", "2026-12-09T11:05:00Z"),
            ],
        ),
    )
    .unwrap();

    // The second finish of the same meeting cannot change the stored snapshot.
    let gen = read_workspace(&conn).unwrap().generation_id;
    let err = apply_changes(&mut conn, &input("op-a-again", 2, &gen, vec![finalized_write("meeting-a", &snapshot_b, "Другая")])).unwrap_err();
    assert_eq!(err.code, "MEETING_FINALIZED");

    // A note still cannot refer to a meeting that does not exist.
    let err = apply_changes(
        &mut conn,
        &input("op-note-missing", 2, &gen, vec![note_write("note-missing", "meeting-missing", "Текст", "2026-12-09T11:05:00Z")]),
    )
    .unwrap_err();
    assert_eq!(err.code, "FOREIGN_KEY_VIOLATION");

    let ws = read_workspace(&conn).unwrap();
    assert_eq!(ws.meetings.iter().filter(|m| m.get("endedAt").and_then(|v| v.as_str()).is_some()).count(), 1);
    assert_eq!(ws.meetings.iter().filter(|m| m.get("endedAt").and_then(|v| v.as_str()).is_none()).count(), 1);
    let a = ws.meetings.iter().find(|m| m.get("id").and_then(|v| v.as_str()) == Some("meeting-a")).unwrap();
    assert_eq!(a.get("finalSnapshotJson").and_then(|v| v.as_str()), Some(snapshot_a.as_str()));
    assert_eq!(ws.notes.iter().filter(|n| n.meeting_id.as_deref() == Some("meeting-b")).count(), 1);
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

fn meeting_columns(conn: &Connection) -> Vec<String> {
    conn.prepare("PRAGMA table_info(meetings)")
        .unwrap()
        .query_map([], |r| r.get::<_, String>(1))
        .unwrap()
        .map(|r| r.unwrap())
        .collect()
}

#[test]
fn r10_meeting_day_is_stored_and_old_rows_stay_readable() {
    let (mut conn, _path) = fresh("meeting-day");
    let columns = meeting_columns(&conn);
    assert!(
        columns.iter().any(|column| column == "meeting_day"),
        "the meetings table must keep the local day of the meeting"
    );
    let gen = read_workspace(&conn).unwrap().generation_id;

    let write = WriteDto {
        entity: "meeting".into(),
        op: "upsert".into(),
        id: "meeting-day".into(),
        data: Some(json!({
            "startedAt": "2026-12-09T18:59:00Z",
            "endedAt": null,
            "previousEnd": null,
            "stage": 1,
            "cursorId": null,
            "notes": "",
            "finalSnapshotJson": null,
            "date": "2026-12-09",
        })),
    };
    apply_changes(&mut conn, &input("op-meeting-day", 0, &gen, vec![write])).unwrap();
    let ws = read_workspace(&conn).unwrap();
    let meeting = ws
        .meetings
        .iter()
        .find(|m| m.get("id").and_then(|v| v.as_str()) == Some("meeting-day"))
        .unwrap();
    assert_eq!(meeting.get("date").and_then(|v| v.as_str()), Some("2026-12-09"));
    assert_eq!(
        meeting.get("startedAt").and_then(|v| v.as_str()),
        Some("2026-12-09T18:59:00Z")
    );

    // A row created before the new field has NULL there and is still readable.
    conn.execute(
        "INSERT INTO meetings(id, started_at, ended_at, previous_end, stage, cursor_id, notes, final_snapshot_json)
         VALUES ('meeting-legacy', '2026-12-08T12:00:00Z', NULL, NULL, 1, NULL, '', NULL)",
        [],
    )
    .unwrap();
    let legacy = read_workspace(&conn).unwrap();
    let old = legacy
        .meetings
        .iter()
        .find(|m| m.get("id").and_then(|v| v.as_str()) == Some("meeting-legacy"))
        .unwrap();
    assert!(old.get("date").map(|value| value.is_null()).unwrap_or(true));
    assert_eq!(
        old.get("startedAt").and_then(|v| v.as_str()),
        Some("2026-12-08T12:00:00Z")
    );
}

#[test]
fn r10_migration_from_v4_adds_meeting_day_and_keeps_old_rows() {
    let n = COUNTER.fetch_add(1, Ordering::SeqCst);
    let dir = std::env::temp_dir().join(format!(
        "traceteam-meeting-v4-{}-{}",
        std::process::id(),
        n
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("workspace.db");
    {
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        for version in 1..=4 {
            apply_single_migration_for_tests(&conn, version).unwrap();
        }
        conn.execute(
            "INSERT INTO meta(id, schema_version, dataset_id, generation_id, rev, as_of_day)
             VALUES (1, 4, 'ds-old', 'gen-old', 0, '2026-12-08')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO workspace_settings(id, jira_base_url, trash_retention_days, standard_workday_minutes, hide_children_of_discussed)
             VALUES (1, '', 30, 480, 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO meetings(id, started_at, ended_at, previous_end, stage, cursor_id, notes, final_snapshot_json)
             VALUES ('meeting-legacy', '2026-12-08T12:00:00Z', NULL, NULL, 1, NULL, '', NULL)",
            [],
        )
        .unwrap();
    }
    let mut conn = open_connection(&path).unwrap();
    let report = migrate_connection(&mut conn, Some(&path), &MigrateOptions::new("2026-12-10")).unwrap();
    assert_eq!(report.from_version, 4);
    assert!(report.to_version >= 5);
    assert!(meeting_columns(&conn).iter().any(|column| column == "meeting_day"));

    let ws = read_workspace(&conn).unwrap();
    let legacy = ws
        .meetings
        .iter()
        .find(|m| m.get("id").and_then(|v| v.as_str()) == Some("meeting-legacy"))
        .unwrap();
    assert_eq!(
        legacy.get("startedAt").and_then(|v| v.as_str()),
        Some("2026-12-08T12:00:00Z")
    );
    assert!(legacy.get("date").map(|value| value.is_null()).unwrap_or(true));
    let _ = std::fs::remove_dir_all(&dir);
}
