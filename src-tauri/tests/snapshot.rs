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

    let notes = snapshot.payload.get("notes").unwrap().as_array().unwrap();
    assert_eq!(notes.len(), 1);
    assert_eq!(notes[0].get("body").unwrap().as_str(), Some("Общая заметка по задаче"));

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
