//! T35 — the snapshot for reading and the version of the protocol.
//!
//! The checks are made on the real files: the snapshot is built from the
//! database, the bytes of the snapshot are checked against the manifest, and
//! the contract fixture is read by both sides.
use std::path::PathBuf;

use rusqlite::Connection;
use serde_json::Value;

use traceteam_lib::db::migrate::{migrate_connection, MigrateOptions};
use traceteam_lib::sync::manifest::sha256_hex;
use traceteam_lib::sync::pairing::SnapshotData;
use traceteam_lib::sync::snapshot::{
    build_snapshot, decode_snapshot, encode_snapshot, manifest_of, validate_snapshot, SnapshotV1,
    TrustedSource,
};

const ROLE_ID: &str = "11111111-1111-4111-8111-000000000003";
const SERVER_ID: &str = "server-01";

/// A unique value that must not leave the machine.
const SECRET_PATH: &str = "/Users/teamlead/secret-plans/q4.plan";
const SECRET_QR: &str = "traceteam-pair-v1:AAAA-BBBB";
const SECRET_TOKEN: &str = "traceteam_tok_9f3a7c21";

fn temp_db(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("traceteam-snapshot-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir.join("traceteam.db")
}

/// A database with a task, a private note, a shared note, a trashed task and
/// an event that holds unique values.
fn make_database(path: &PathBuf) -> Connection {
    let mut conn = Connection::open(path).unwrap();
    let options = MigrateOptions::new("2026-12-09");
    migrate_connection(&mut conn, Some(path), &options).unwrap();
    conn.execute(
        "INSERT INTO employees(id, role_id, full_name, color, archived_at) VALUES (?1, ?2, ?3, ?4, NULL)",
        rusqlite::params!["emp-1", ROLE_ID, "Сидоров Алексей", "#66C58B"],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO tasks(id, kind, parent_id, title, description, jira_key, position, created_at, trash_group_id)
         VALUES ('task-1', 'atomic', NULL, 'Проверка адреса', NULL, 'TT-114', 1, '2026-12-07T09:00:00Z', NULL)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO trash_groups(id, removed_at, root_id) VALUES ('trash-1', '2026-12-08T09:00:00Z', 'task-2')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO tasks(id, kind, parent_id, title, description, jira_key, position, created_at, trash_group_id)
         VALUES ('task-2', 'atomic', NULL, 'Удалённая задача', NULL, NULL, 2, '2026-12-07T09:00:00Z', 'trash-1')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO notes(id, scope, subject_id, meeting_id, body, created_at, updated_at)
         VALUES ('note-private', 'employee_private', 'emp-1', NULL, 'Личная заметка владельца', '2026-12-08T09:00:00Z', '2026-12-08T09:00:00Z')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO notes(id, scope, subject_id, meeting_id, body, created_at, updated_at)
         VALUES ('note-shared', 'task', 'task-1', NULL, 'Общая заметка по задаче', '2026-12-08T09:00:00Z', '2026-12-08T09:00:00Z')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO events(id, operation_id, rev, ordinal, at, day, entity_kind, entity_id, type, before, after, meeting_id, comment)
         VALUES ('ev-1', 'op-1', 1, 0, '2026-12-07T09:00:00Z', '2026-12-07', 'task', 'task-1', 'created', NULL, ?1, NULL, ?2)",
        rusqlite::params![
            format!("{{\"path\":\"{SECRET_PATH}\",\"qr\":\"{SECRET_QR}\",\"token\":\"{SECRET_TOKEN}\"}}"),
            format!("Вложенное значение {SECRET_PATH}")
        ],
    )
    .unwrap();
    conn
}

/// The path of the contract fixture.
fn fixture() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/contracts/snapshot-v1.json")
}

/// Every string of the value, including the nested ones.
fn strings_of(value: &Value, out: &mut Vec<String>) {
    match value {
        Value::String(text) => out.push(text.clone()),
        Value::Array(items) => items.iter().for_each(|item| strings_of(item, out)),
        Value::Object(map) => map.values().for_each(|item| strings_of(item, out)),
        _ => {}
    }
}

#[test]
fn t35_the_snapshot_is_built_from_one_revision_and_has_no_trash() {
    let path = temp_db("build");
    let conn = make_database(&path);
    let rev: i64 = conn
        .query_row("SELECT rev FROM meta WHERE id = 1", [], |row| row.get(0))
        .unwrap();

    let snapshot = build_snapshot(&conn, SERVER_ID, "2026-12-09T10:00:00Z").unwrap();
    assert_eq!(snapshot.schema_version, 1);
    assert_eq!(snapshot.server_id, SERVER_ID);
    assert_eq!(snapshot.rev, rev);
    assert_eq!(snapshot.as_of_day, "2026-12-09");

    let payload = &snapshot.payload;
    // The trashed task does not leave the snapshot.
    let tasks = payload.get("tasks").unwrap().as_array().unwrap();
    assert_eq!(tasks.len(), 1);
    assert_eq!(tasks[0].get("id").unwrap().as_str(), Some("task-1"));
    assert!(payload.get("trashGroups").unwrap().as_array().unwrap().is_empty());

    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

#[test]
fn t35_the_private_note_stays_with_the_owner() {
    let path = temp_db("private");
    let conn = make_database(&path);
    let snapshot = build_snapshot(&conn, SERVER_ID, "2026-12-09T10:00:00Z").unwrap();

    // Review #02 (clarified): the owner's paired iPhone receives the current
    // private notes, so they stay in the snapshot for the owner.
    let notes = snapshot.payload.get("notes").unwrap().as_array().unwrap();
    assert_eq!(notes.len(), 2);
    assert!(notes.iter().any(|note| note.get("body").unwrap().as_str() == Some("Общая заметка по задаче")));
    let private = notes
        .iter()
        .find(|note| note.get("scope").and_then(Value::as_str) == Some("employee_private"))
        .expect("the owner's private note is available in the snapshot");
    assert_eq!(private.get("body").unwrap().as_str(), Some("Личная заметка владельца"));
    assert_eq!(private.get("subjectId").unwrap().as_str(), Some("emp-1"));

    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

#[test]
fn t35_the_snapshot_has_no_paths_no_qr_and_no_tokens() {
    let path = temp_db("secrets");
    let conn = make_database(&path);
    let snapshot = build_snapshot(&conn, SERVER_ID, "2026-12-09T10:00:00Z").unwrap();

    let mut strings = Vec::new();
    strings_of(&snapshot.payload, &mut strings);
    for text in strings {
        assert!(!text.contains(SECRET_PATH), "the path stayed in the snapshot: {text}");
        assert!(!text.contains(SECRET_QR), "the QR stayed in the snapshot: {text}");
        assert!(!text.contains(SECRET_TOKEN), "the token stayed in the snapshot: {text}");
    }

    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

#[test]
fn t35_the_manifest_matches_the_bytes_and_the_snapshot_is_accepted() {
    let path = temp_db("manifest");
    let conn = make_database(&path);
    let snapshot = build_snapshot(&conn, SERVER_ID, "2026-12-09T10:00:00Z").unwrap();
    let bytes = encode_snapshot(&snapshot).unwrap();
    let manifest = manifest_of(&snapshot, &bytes);
    assert_eq!(manifest.size, bytes.len() as u64);
    assert_eq!(manifest.sha256, sha256_hex(&bytes));
    assert_eq!(manifest.rev, snapshot.rev);

    let trusted = TrustedSource {
        server_id: SERVER_ID.to_string(),
        dataset_id: snapshot.dataset_id.clone(),
        generation_id: snapshot.generation_id.clone(),
        rev: snapshot.rev,
    };
    let validated = validate_snapshot(&bytes, &manifest, &trusted).unwrap();
    assert_eq!(validated.snapshot.rev, snapshot.rev);
    assert_eq!(validated.manifest.sha256, manifest.sha256);

    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

#[test]
fn t35_the_old_revision_the_unknown_version_and_the_broken_stream_are_refused() {
    let path = temp_db("refused");
    let conn = make_database(&path);
    let snapshot = build_snapshot(&conn, SERVER_ID, "2026-12-09T10:00:00Z").unwrap();
    let bytes = encode_snapshot(&snapshot).unwrap();
    let manifest = manifest_of(&snapshot, &bytes);
    let trusted = TrustedSource {
        server_id: SERVER_ID.to_string(),
        dataset_id: snapshot.dataset_id.clone(),
        generation_id: snapshot.generation_id.clone(),
        rev: snapshot.rev,
    };

    // A newer revision on the phone: the old snapshot is not accepted.
    let newer = TrustedSource { rev: snapshot.rev + 1, ..trusted.clone() };
    let error = validate_snapshot(&bytes, &manifest, &newer).unwrap_err();
    assert_eq!(error.code, "SNAPSHOT_STALE_REVISION");

    // A broken stream: the size does not match the manifest.
    let mut broken = bytes.clone();
    broken.truncate(bytes.len() / 2);
    let error = validate_snapshot(&broken, &manifest, &trusted).unwrap_err();
    assert_eq!(error.code, "SNAPSHOT_SIZE_MISMATCH");

    // An unknown version of the format.
    let mut unknown = snapshot.clone();
    unknown.schema_version = 2;
    let unknown_bytes = encode_snapshot(&unknown).unwrap();
    let unknown_manifest = manifest_of(&unknown, &unknown_bytes);
    let error = validate_snapshot(&unknown_bytes, &unknown_manifest, &trusted).unwrap_err();
    assert_eq!(error.code, "SNAPSHOT_UNSUPPORTED_VERSION");

    // Another server is not trusted.
    let other = TrustedSource { server_id: "server-02".into(), ..trusted.clone() };
    let error = validate_snapshot(&bytes, &manifest, &other).unwrap_err();
    assert_eq!(error.code, "SNAPSHOT_UNTRUSTED_SERVER");

    // A changed generation after a restore needs a confirmation.
    let changed = TrustedSource { generation_id: "generation-2".into(), ..trusted.clone() };
    let error = validate_snapshot(&bytes, &manifest, &changed).unwrap_err();
    assert_eq!(error.code, "SNAPSHOT_GENERATION_CHANGED");

    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

#[test]
fn t35_the_contract_fixture_is_read_the_same_way_on_both_sides() {
    let text = std::fs::read_to_string(fixture()).unwrap();
    let snapshot: SnapshotV1 = serde_json::from_str(&text).unwrap();
    assert_eq!(snapshot.schema_version, 1);
    assert_eq!(snapshot.server_id, SERVER_ID);

    // The fields of the format are explicit: the fields of the envelope are
    // not repeated inside the payload.
    for field in ["serverId", "createdAt", "payload"] {
        assert!(
            snapshot.payload.get(field).is_none(),
            "the field {field} does not belong to the payload"
        );
    }
    // The payload is the work set that both sides read.
    for field in ["tasks", "employees", "calendar", "events", "notes", "atomics"] {
        assert!(snapshot.payload.get(field).is_some(), "the payload has no {field}");
    }

    // The fixture passes the check against itself.
    let bytes = serde_json::to_vec(&snapshot).unwrap();
    let manifest = manifest_of(&snapshot, &bytes);
    let trusted = TrustedSource {
        server_id: snapshot.server_id.clone(),
        dataset_id: snapshot.dataset_id.clone(),
        generation_id: snapshot.generation_id.clone(),
        rev: snapshot.rev,
    };
    let validated = validate_snapshot(&bytes, &manifest, &trusted).unwrap();
    assert_eq!(validated.snapshot.rev, snapshot.rev);
}

#[test]
fn t35_the_compression_is_used_only_when_it_helps_and_the_unpacked_size_is_limited() {
    let path = temp_db("compress");
    let conn = make_database(&path);
    let mut snapshot = build_snapshot(&conn, SERVER_ID, "2026-12-09T10:00:00Z").unwrap();
    let small = encode_snapshot(&snapshot).unwrap();
    // A small snapshot is not compressed.
    assert!(small.len() < 64 * 1024);
    assert_eq!(decode_snapshot(&small).unwrap().rev, snapshot.rev);

    // A large snapshot is compressed and read back without a change.
    let filler = "Заметка о плане. ".repeat(20000);
    snapshot.payload["notes"] = serde_json::json!([{
        "id": "n-big",
        "scope": "task",
        "subjectId": "task-1",
        "meetingId": Value::Null,
        "body": filler,
        "createdAt": "2026-12-08T09:00:00Z",
        "updatedAt": "2026-12-08T09:00:00Z",
    }]);
    let bytes = encode_snapshot(&snapshot).unwrap();
    assert!(bytes.len() < filler.len(), "the snapshot was not compressed");
    let decoded = decode_snapshot(&bytes).unwrap();
    assert_eq!(decoded.rev, snapshot.rev);

    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

/// B1 (review #02): the owner's private notes stay in the snapshot for the
/// paired iPhone, while their text never leaks into events, nested records or
/// serialized fields. The source database itself is not changed.
mod b1_review {
    use super::*;
    use serde_json::json;
    use traceteam_lib::db::transaction::{apply_changes, ApplyChangesInput, ChangeDto, WriteDto};
    use traceteam_lib::db::workspace::read_workspace;

    fn notes_database(tag: &str) -> (Connection, PathBuf) {
        let path = temp_db(tag);
        let mut conn = Connection::open(&path).unwrap();
        let options = MigrateOptions::new("2026-12-09");
        migrate_connection(&mut conn, Some(&path), &options).unwrap();
        conn.execute(
            "INSERT INTO employees(id, role_id, full_name, color, archived_at) VALUES (?1, ?2, ?3, ?4, NULL)",
            rusqlite::params!["emp-1", ROLE_ID, "Сидоров Алексей", "#66C58B"],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO tasks(id, kind, parent_id, title, description, jira_key, position, created_at, trash_group_id)
             VALUES ('task-1', 'atomic', NULL, 'Проверка адреса', NULL, 'TT-114', 1, '2026-12-07T09:00:00Z', NULL)",
            [],
        )
        .unwrap();
        (conn, path)
    }

    fn note_data(scope: &str, subject_id: &str, body: &str) -> Value {
        json!({
            "scope": scope,
            "subjectId": subject_id,
            "meetingId": null,
            "body": body,
            "createdAt": "2026-12-09T10:00:00Z",
            "updatedAt": "2026-12-09T10:00:00Z",
        })
    }

    fn apply(
        conn: &mut Connection,
        operation_id: &str,
        write: WriteDto,
        change: ChangeDto,
        meeting_id: Option<&str>,
        at: &str,
    ) {
        let ws = read_workspace(conn).unwrap();
        let input = ApplyChangesInput {
            operation_id: operation_id.to_string(),
            generation_id: ws.generation_id.clone(),
            expected_rev: ws.rev,
            meeting_id: meeting_id.map(|m| m.to_string()),
            writes: vec![write],
            changes: vec![change],
            at: Some(at.to_string()),
            day: Some("2026-12-09".to_string()),
        };
        apply_changes(conn, &input).expect("change is applied");
    }

    fn create_note(conn: &mut Connection, operation_id: &str, id: &str, scope: &str, subject_id: &str, body: &str, at: &str) {
        let data = note_data(scope, subject_id, body);
        apply(
            conn,
            operation_id,
            WriteDto { entity: "note".into(), op: "upsert".into(), id: id.into(), data: Some(data) },
            ChangeDto {
                entity_kind: "note".into(),
                entity_id: id.into(),
                change_type: "created".into(),
                before: None,
                after: Some(json!({ "body": body, "scope": scope, "subjectId": subject_id })),
                comment: None,
            },
            None,
            at,
        );
    }

    fn update_note_body(conn: &mut Connection, operation_id: &str, id: &str, old_body: &str, new_body: &str, comment: Option<&str>, at: &str) {
        let mut data = note_data("employee_private", "emp-1", new_body);
        data["createdAt"] = json!("2026-12-09T10:00:00Z");
        data["updatedAt"] = json!(at);
        apply(
            conn,
            operation_id,
            WriteDto { entity: "note".into(), op: "upsert".into(), id: id.into(), data: Some(data) },
            ChangeDto {
                entity_kind: "note".into(),
                entity_id: id.into(),
                change_type: "updated".into(),
                before: Some(json!({ "body": old_body })),
                after: Some(json!({ "body": new_body })),
                comment: comment.map(|c| c.to_string()),
            },
            None,
            at,
        );
    }

    fn delete_note(conn: &mut Connection, operation_id: &str, id: &str, body: &str, at: &str) {
        apply(
            conn,
            operation_id,
            WriteDto { entity: "note".into(), op: "delete".into(), id: id.into(), data: None },
            ChangeDto {
                entity_kind: "note".into(),
                entity_id: id.into(),
                change_type: "deleted".into(),
                before: Some(note_data("employee_private", "emp-1", body)),
                after: None,
                comment: None,
            },
            None,
            at,
        );
    }

    /// Every text of the value, including strings that hold serialized JSON.
    fn every_text(value: &Value, out: &mut Vec<String>) {
        match value {
            Value::String(text) => {
                out.push(text.clone());
                let trimmed = text.trim();
                if trimmed.starts_with('{') || trimmed.starts_with('[') {
                    if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                        every_text(&parsed, out);
                    }
                }
            }
            Value::Array(items) => items.iter().for_each(|item| every_text(item, out)),
            Value::Object(map) => map.values().for_each(|item| every_text(item, out)),
            _ => {}
        }
    }

    fn assert_no_text(value: &Value, control: &str, place: &str) {
        let mut texts = Vec::new();
        every_text(value, &mut texts);
        for text in texts {
            assert!(
                !text.contains(control),
                "{place} contains the private control string {control}: {text}"
            );
        }
    }

    fn assert_payload_without_notes_has_no_text(payload: &Value, control: &str) {
        let mut rest = payload.clone();
        if let Value::Object(map) = &mut rest {
            map.remove("notes");
        }
        assert_no_text(&rest, control, "the snapshot payload outside the owner's notes");
        if let Some(notes) = payload.get("notes").and_then(Value::as_array) {
            for note in notes {
                if note.get("scope").and_then(Value::as_str) != Some("employee_private") {
                    assert_no_text(note, control, "a shared note");
                }
            }
        }
    }

    #[test]
    fn t35_review_b1_two_private_notes_are_available_to_the_owner_and_hidden_from_events() {
        let (mut conn, path) = notes_database("b1-two-notes");
        let body_a = "КОНТРОЛЬ-ЛИЧНАЯ-ЗАПИСЬ-ПЕРВАЯ";
        let body_b = "КОНТРОЛЬ-ЛИЧНАЯ-ЗАПИСЬ-ТРЕТЬЯ";
        let body_a_changed = "КОНТРОЛЬ-ЛИЧНАЯ-ЗАПИСЬ-ИЗМЕНЕННАЯ";
        let shared = "КОНТРОЛЬ-ОБЩИЙ-КОММЕНТАРИЙ";

        create_note(&mut conn, "op-a", "note-a", "employee_private", "emp-1", body_a, "2026-12-09T10:00:00Z");
        create_note(&mut conn, "op-b", "note-b", "employee_private", "emp-1", body_b, "2026-12-09T10:01:00Z");
        create_note(&mut conn, "op-shared", "note-shared", "task", "task-1", shared, "2026-12-09T10:02:00Z");

        // The first snapshot carries both current private notes for the employee.
        let first = build_snapshot(&conn, SERVER_ID, "2026-12-09T10:03:00Z").unwrap();
        let first_notes = first.payload.get("notes").unwrap().as_array().unwrap();
        let own: Vec<&Value> = first_notes
            .iter()
            .filter(|n| n.get("scope").and_then(Value::as_str) == Some("employee_private"))
            .filter(|n| n.get("subjectId").and_then(Value::as_str) == Some("emp-1"))
            .collect();
        assert_eq!(own.len(), 2, "the owner's phone receives both current private notes");
        let bodies: Vec<&str> = own.iter().filter_map(|n| n.get("body").and_then(Value::as_str)).collect();
        assert!(bodies.contains(&body_a) && bodies.contains(&body_b), "bodies: {bodies:?}");
        // The shared task comment stays available.
        assert!(first_notes.iter().any(|n| n.get("body").and_then(Value::as_str) == Some(shared)));
        // The private text does not leak into events or other serialized fields.
        assert_payload_without_notes_has_no_text(&first.payload, body_a);
        assert_payload_without_notes_has_no_text(&first.payload, body_b);
        assert_no_text(&first.payload["events"], body_a, "events");
        assert_no_text(&first.payload["events"], body_b, "events");
        // The first path (SyncState::new) uses the same allowed content.
        let first_state = traceteam_lib::sync::pairing::SyncState::new(
            SnapshotData::from_snapshot(first.clone()),
            Some(SERVER_ID.to_string()),
            None,
        )
        .unwrap();
        let served = String::from_utf8(first_state.snapshot_bytes()).unwrap();
        assert!(served.contains(body_a) && served.contains(body_b), "the paired phone gets the current notes");

        // One note is changed (the event carries only the body, no scope), the other is deleted.
        update_note_body(&mut conn, "op-a2", "note-a", body_a, body_a_changed, Some(body_a_changed), "2026-12-09T10:04:00Z");
        delete_note(&mut conn, "op-b2", "note-b", body_b, "2026-12-09T10:05:00Z");

        let second = build_snapshot(&conn, SERVER_ID, "2026-12-09T10:06:00Z").unwrap();
        let second_notes = second.payload.get("notes").unwrap().as_array().unwrap();
        let own: Vec<&Value> = second_notes
            .iter()
            .filter(|n| n.get("scope").and_then(Value::as_str) == Some("employee_private"))
            .collect();
        assert_eq!(own.len(), 1, "after deleting the note only one current private note remains");
        assert_eq!(own[0].get("id").and_then(Value::as_str), Some("note-a"));
        assert_eq!(own[0].get("body").and_then(Value::as_str), Some(body_a_changed));
        assert!(!second_notes.iter().any(|n| n.get("id").and_then(Value::as_str) == Some("note-b")));
        assert!(second_notes.iter().any(|n| n.get("body").and_then(Value::as_str) == Some(shared)));
        for control in [body_a, body_a_changed, body_b] {
            assert_payload_without_notes_has_no_text(&second.payload, control);
            assert_no_text(&second.payload["events"], control, "events");
            assert_no_text(&second.payload["meetings"], control, "meetings");
        }

        // The update of the service serves the refreshed note and no deleted text.
        first_state.update_snapshot(second.clone());
        let served = String::from_utf8(first_state.snapshot_bytes()).unwrap();
        assert!(served.contains(body_a_changed));
        assert!(!served.contains(body_b), "the deleted private note is not served after the update");
        assert!(!served.contains(body_a), "the old text of the changed note is not served after the update");
        // The first snapshot path from the workspace value gives the same allowed content.
        let from_value = SnapshotData::from_workspace_value(
            &serde_json::to_value(read_workspace(&conn).unwrap()).unwrap(),
        )
        .unwrap();
        assert_eq!(from_value.payload, second.payload);
        assert_no_text(&from_value.payload["events"], body_b, "events of the first path");
        assert_no_text(&from_value.payload["events"], body_a_changed, "events of the first path");

        // The local history of the owner in the database keeps the original records.
        let stored_events: Vec<String> = conn
            .prepare("SELECT COALESCE(before, '') || COALESCE(after, '') || COALESCE(comment, '') FROM events WHERE entity_id IN ('note-a', 'note-b')")
            .unwrap()
            .query_map([], |row| row.get::<_, String>(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        let local = stored_events.join("\n");
        assert!(local.contains(body_b), "the source database is not rewritten for the snapshot");
        assert!(local.contains(body_a_changed));

        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn f05_the_text_of_a_private_note_does_not_change_the_working_fields() {
        let (mut conn, path) = notes_database("f05-working-fields");
        // The private note repeats the values of the working fields: the day
        // of the snapshot, the status of a task and the name of a person.
        let control = "2026-12-09";
        create_note(&mut conn, "op-note", "note-1", "employee_private", "emp-1", control, "2026-12-09T10:00:00Z");

        let snapshot = build_snapshot(&conn, SERVER_ID, "2026-12-09T10:03:00Z").unwrap();
        let payload = &snapshot.payload;

        // The working day of the snapshot is intact.
        assert_eq!(
            payload.get("asOfDay").and_then(|v| v.as_str()),
            Some("2026-12-09"),
            "F05: the working day is not replaced by the text of the note"
        );
        // The periods of the cycles keep their dates.
        let cycles = payload.get("cycles").and_then(|v| v.as_array()).unwrap();
        for cycle in cycles {
            for period in cycle.get("periods").and_then(|v| v.as_array()).unwrap() {
                let start = period.get("start").and_then(|v| v.as_str()).unwrap_or("");
                assert!(!start.is_empty() && start != "[скрыто]", "F05: the start of a period is intact: {start}");
            }
        }
        // The names of the employees and the statuses of the tasks are intact.
        let employees = payload.get("employees").and_then(|v| v.as_array()).unwrap();
        for employee in employees {
            let name = employee.get("fullName").and_then(|v| v.as_str()).unwrap_or("");
            assert_ne!(name, "[скрыто]", "F05: the name of an employee is intact");
        }
        // The owner still sees the note in the profile of the employee.
        let notes = payload.get("notes").and_then(|v| v.as_array()).unwrap();
        let own: Vec<&Value> = notes
            .iter()
            .filter(|n| n.get("scope").and_then(|v| v.as_str()) == Some("employee_private"))
            .collect();
        assert_eq!(own.len(), 1, "F05: the owner sees the private note");
        assert_eq!(own[0].get("body").and_then(|v| v.as_str()), Some(control));

        // The text of a private note does not reach the history of the day.
        let secret = "КОНТРОЛЬ-ЛИЧНАЯ-ЗАПИСЬ-F05";
        create_note(&mut conn, "op-note-2", "note-2", "employee_private", "emp-1", secret, "2026-12-09T10:05:00Z");
        let second = build_snapshot(&conn, SERVER_ID, "2026-12-09T10:06:00Z").unwrap();
        assert_no_text(&second.payload["events"], secret, "events");
        assert_no_text(&second.payload["meetings"], secret, "meetings");

        // The structure of the payload is checked before it is published.
        traceteam_lib::sync::snapshot::validate_payload_structure(payload, &snapshot).unwrap();
        let mut broken = snapshot.clone();
        broken.payload["asOfDay"] = json!("не дата");
        assert!(
            traceteam_lib::sync::snapshot::validate_payload_structure(&broken.payload, &broken).is_err(),
            "F05: an invalid payload is refused"
        );

        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn t35_review_b1_nested_events_and_serialized_fields_are_cleaned_without_touching_the_database() {
        let (mut conn, path) = notes_database("b1-nested");
        let control = "КОНТРОЛЬ-ЛИЧНАЯ-ВЛОЖЕННАЯ";
        create_note(&mut conn, "op-note", "note-1", "employee_private", "emp-1", control, "2026-12-09T10:00:00Z");

        // An event with a nested body and a comment, as left by the history of a private note.
        apply(
            &mut conn,
            "op-history",
            WriteDto { entity: "note".into(), op: "upsert".into(), id: "note-1".into(), data: Some(note_data("employee_private", "emp-1", control)) },
            ChangeDto {
                entity_kind: "note".into(),
                entity_id: "note-1".into(),
                change_type: "updated".into(),
                before: Some(json!({ "note": { "scope": "employee_private", "body": control } })),
                after: Some(json!({ "body": control, "scope": "employee_private", "nested": { "body": control } })),
                comment: Some(control.to_string()),
            },
            None,
            "2026-12-09T10:02:00Z",
        );
        // A serialized meeting snapshot that still holds the private text.
        let serialized = json!({
            "id": "meeting-1",
            "comments": [{ "scope": "meeting", "body": control }],
        })
        .to_string();
        apply(
            &mut conn,
            "op-meeting",
            WriteDto {
                entity: "meeting".into(),
                op: "upsert".into(),
                id: "meeting-1".into(),
                data: Some(json!({
                    "startedAt": "2026-12-09T09:00:00Z",
                    "endedAt": "2026-12-09T09:30:00Z",
                    "previousEnd": null,
                    "stage": 2,
                    "cursorId": null,
                    "notes": "Итоги встречи",
                    "finalSnapshotJson": serialized,
                })),
            },
            ChangeDto {
                entity_kind: "meeting".into(),
                entity_id: "meeting-1".into(),
                change_type: "finalized".into(),
                before: None,
                after: Some(json!({ "id": "meeting-1", "endedAt": "2026-12-09T09:30:00Z" })),
                comment: None,
            },
            None,
            "2026-12-09T10:03:00Z",
        );

        let snapshot = build_snapshot(&conn, SERVER_ID, "2026-12-09T10:04:00Z").unwrap();
        // The private note itself stays for the owner's phone.
        let notes = snapshot.payload.get("notes").unwrap().as_array().unwrap();
        assert!(notes.iter().any(|n| n.get("body").and_then(Value::as_str) == Some(control)));
        // Nothing else in the payload carries the private text.
        assert_payload_without_notes_has_no_text(&snapshot.payload, control);
        assert_no_text(&snapshot.payload["events"], control, "events");
        assert_no_text(&snapshot.payload["meetings"], control, "meetings");
        // The meeting record stays valid JSON with the redacted placeholder.
        let meeting_json = snapshot.payload["meetings"][0]["finalSnapshotJson"].as_str().unwrap();
        let parsed: Value = serde_json::from_str(meeting_json).unwrap();
        assert_no_text(&parsed, control, "serialized meeting snapshot");
        assert_eq!(parsed["comments"][0]["body"].as_str(), Some("[скрыто]"));

        // The source database is not changed by filtering the snapshot.
        let raw = read_workspace(&conn).unwrap();
        let raw_value = serde_json::to_value(&raw).unwrap();
        assert!(raw_value["events"].to_string().contains(control));
        assert!(raw_value["meetings"].to_string().contains(control));
        assert!(raw_value["notes"].to_string().contains(control));

        // The second snapshot path uses the same policy.
        let from_value = SnapshotData::from_workspace_value(&raw_value).unwrap();
        assert_payload_without_notes_has_no_text(&from_value.payload, control);
        assert_no_text(&from_value.payload["events"], control, "events via SnapshotData");
        assert_no_text(&from_value.payload["meetings"], control, "meetings via SnapshotData");
        assert!(from_value.payload["notes"].to_string().contains(control));
        // Both paths give the same allowed content for the same database.
        assert_eq!(snapshot.payload, from_value.payload);

        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }
}
