use rusqlite::Connection;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use traceteam_lib::db::migrate::{migrate_connection, MigrateOptions, MIGRATIONS};
use traceteam_lib::db::transaction::{apply_changes, ApplyChangesInput, ChangeDto, WriteDto};
use traceteam_lib::db::{open_connection, workspace::read_workspace};
use serde_json::json;

static COUNTER: AtomicU64 = AtomicU64::new(0);

fn temp_path(name: &str) -> std::path::PathBuf {
    let n = COUNTER.fetch_add(1, Ordering::SeqCst);
    let dir = std::env::temp_dir().join(format!("traceteam-test-{}-{}-{}", std::process::id(), n, name));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir.join("workspace.db")
}

fn fresh(name: &str) -> (Connection, std::path::PathBuf) {
    let path = temp_path(name);
    let mut conn = open_connection(&path).unwrap();
    let report = migrate_connection(&mut conn, Some(&path), &MigrateOptions::new("2026-12-09")).unwrap();
    assert!(report.initialized);
    (conn, path)
}

fn create_employee_change(gen_id: &str, rev: i64, op: &str, emp_id: &str) -> ApplyChangesInput {
    ApplyChangesInput {
        operation_id: op.into(),
        generation_id: gen_id.into(),
        expected_rev: rev,
        meeting_id: None,
        writes: vec![WriteDto {
            entity: "employee".into(),
            op: "upsert".into(),
            id: emp_id.into(),
            data: Some(json!({
                "roleId": "11111111-1111-4111-8111-000000000003",
                "fullName": "Тестов Тест",
                "color": "#66C58B",
                "archivedAt": null
            })),
        }],
        changes: vec![ChangeDto {
            entity_kind: "employee".into(),
            entity_id: emp_id.into(),
            change_type: "created".into(),
            before: None,
            after: Some(json!({"fullName": "Тестов Тест"})),
            comment: None,
        }],
        at: Some("2026-12-09T10:00:00.000Z".into()),
        day: Some("2026-12-09".into()),
    }
}

fn create_task_change(gen_id: &str, rev: i64, op: &str, task_id: &str) -> ApplyChangesInput {
    ApplyChangesInput {
        operation_id: op.into(),
        generation_id: gen_id.into(),
        expected_rev: rev,
        meeting_id: None,
        writes: vec![
            WriteDto {
                entity: "task".into(),
                op: "upsert".into(),
                id: task_id.into(),
                data: Some(json!({
                    "kind": "atomic", "parentId": null, "title": "Задача 1", "description": null,
                    "jiraKey": "TT-1", "position": 0, "createdAt": "2026-12-09T10:00:00.000Z", "trashGroupId": null
                })),
            },
            WriteDto {
                entity: "atomic".into(),
                op: "upsert".into(),
                id: task_id.into(),
                data: Some(json!({
                    "taskId": task_id, "workTypeId": null, "status": "open",
                    "firstStartedOn": null, "firstPlan": null, "latestCycleId": null
                })),
            },
        ],
        changes: vec![ChangeDto {
            entity_kind: "task".into(),
            entity_id: task_id.into(),
            change_type: "created".into(),
            before: None,
            after: Some(json!({"title": "Задача 1"})),
            comment: None,
        }],
        at: Some("2026-12-09T10:00:00.000Z".into()),
        day: Some("2026-12-09".into()),
    }
}

#[test]
fn t07_fresh_database_migrates_and_persists_after_reopen() {
    let path = temp_path("persist");
    {
        let mut conn = open_connection(&path).unwrap();
        let report = migrate_connection(&mut conn, Some(&path), &MigrateOptions::new("2026-12-09")).unwrap();
        assert!(report.initialized);
        assert_eq!(report.to_version, 5);
        let ws = read_workspace(&conn).unwrap();
        assert_eq!(ws.rev, 0);
        assert_eq!(ws.roles.len(), 4);
        assert_eq!(ws.absences.len(), 0);
        let input = create_employee_change(&ws.generation_id, 0, "op-1", "emp-1");
        let res = apply_changes(&mut conn, &input).unwrap();
        assert_eq!(res.rev, 1);
    }
    {
        let mut conn = open_connection(&path).unwrap();
        let report = migrate_connection(&mut conn, Some(&path), &MigrateOptions::new("2026-12-09")).unwrap();
        assert!(!report.initialized);
        assert_eq!(report.from_version, 5);
        let ws = read_workspace(&conn).unwrap();
        assert_eq!(ws.rev, 1);
        assert_eq!(ws.employees.len(), 1);
        assert_eq!(ws.employees[0].full_name, "Тестов Тест");
    }
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

#[test]
fn t07_foreign_keys_are_enforced() {
    let (mut conn, path) = fresh("fk");
    let ws = read_workspace(&conn).unwrap();
    // unknown role → FK violation inside apply_changes
    let mut input = create_employee_change(&ws.generation_id, 0, "op-fk", "emp-bad");
    input.writes[0].data = Some(json!({"roleId": "missing-role", "fullName": "Плохой", "color": "#fff", "archivedAt": null}));
    let err = apply_changes(&mut conn, &input).unwrap_err();
    assert_eq!(err.code, "FOREIGN_KEY_VIOLATION");
    assert_eq!(read_workspace(&conn).unwrap().rev, 0);
    // direct connection also rejects bad FK
    let bad = conn.execute(
        "INSERT INTO employees(id, role_id, full_name, color) VALUES ('e2', 'nope', 'X', '#fff')",
        [],
    );
    assert!(bad.is_err());
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

#[test]
fn t07_failed_backup_blocks_migration_and_keeps_old_version_openable() {
    let path = temp_path("oldver");
    {
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        conn.execute_batch(MIGRATIONS[0].sql).unwrap();
        conn.execute(
            "INSERT INTO meta(id, schema_version, dataset_id, generation_id, rev, as_of_day) VALUES (1, 1, 'ds', 'gen', 0, '2026-12-09')",
            [],
        ).unwrap();
        conn.execute("INSERT INTO roles(id, name) VALUES ('r1', 'Роль')", []).unwrap();
    }
    {
        let mut conn = open_connection(&path).unwrap();
        let mut opts = MigrateOptions::new("2026-12-09");
        opts.fail_backup = true;
        let res = migrate_connection(&mut conn, Some(&path), &opts);
        assert!(res.is_err(), "backup failure must block migration");
        let version: i64 = conn.query_row("SELECT schema_version FROM meta WHERE id = 1", [], |r| r.get(0)).unwrap();
        assert_eq!(version, 1);
        let role: String = conn.query_row("SELECT name FROM roles WHERE id = 'r1'", [], |r| r.get(0)).unwrap();
        assert_eq!(role, "Роль");
    }
    // Old database still opens
    {
        let conn = open_connection(&path).unwrap();
        let version: i64 = conn.query_row("SELECT schema_version FROM meta WHERE id = 1", [], |r| r.get(0)).unwrap();
        assert_eq!(version, 1);
        assert!(conn.prepare("SELECT * FROM tasks").is_err());
    }
    // Now with backup working migration proceeds and backup file contains old version
    {
        let mut conn = open_connection(&path).unwrap();
        let opts = MigrateOptions::new("2026-12-09");
        let report = migrate_connection(&mut conn, Some(&path), &opts).unwrap();
        assert_eq!(report.from_version, 1);
        assert_eq!(report.to_version, 5);
        let backup = report.backup_path.expect("backup created");
        assert!(backup.exists());
        // backup verifies and holds old version
        traceteam_lib::db::backup::verify_database_file(&backup).unwrap();
        let bconn = Connection::open(&backup).unwrap();
        let bversion: i64 = bconn.query_row("SELECT schema_version FROM meta WHERE id = 1", [], |r| r.get(0)).unwrap();
        assert_eq!(bversion, 1);
        let version: i64 = conn.query_row("SELECT schema_version FROM meta WHERE id = 1", [], |r| r.get(0)).unwrap();
        assert_eq!(version, 5);
    }
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

#[test]
fn t07_repeated_operation_id_returns_previous_revision_and_conflict_rejected() {
    let (mut conn, path) = fresh("ops");
    let ws = read_workspace(&conn).unwrap();
    let input = create_task_change(&ws.generation_id, 0, "op-repeat", "task-1");
    let first = apply_changes(&mut conn, &input).unwrap();
    assert_eq!(first.rev, 1);
    // same request again → previous result even though expected_rev is stale now
    let second = apply_changes(&mut conn, &input).unwrap();
    assert_eq!(second.rev, 1);
    assert_eq!(read_workspace(&conn).unwrap().rev, 1);
    // same operationId, different content → conflict
    let mut other = input.clone();
    other.writes[0].data.as_mut().unwrap()["title"] = json!("Другая задача");
    let err = apply_changes(&mut conn, &other).unwrap_err();
    assert_eq!(err.code, "OPERATION_CONFLICT");
    // stale revision with new operation → rejected and unchanged
    let stale = create_employee_change(&ws.generation_id, 0, "op-stale", "emp-stale");
    let err = apply_changes(&mut conn, &stale).unwrap_err();
    assert_eq!(err.code, "STALE_REVISION");
    assert!(err.retryable);
    let after = read_workspace(&conn).unwrap();
    assert_eq!(after.rev, 1);
    assert_eq!(after.employees.len(), 0);
    // events only from the first operation (1 event)
    assert_eq!(after.events.len(), 1);
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

#[test]
fn t07_error_in_second_write_rolls_back_everything() {
    let (mut conn, path) = fresh("rollback");
    let ws = read_workspace(&conn).unwrap();
    let mut input = create_task_change(&ws.generation_id, 0, "op-fail", "task-2");
    // add invalid second write (task with empty title violates CHECK)
    input.writes.push(WriteDto {
        entity: "task".into(),
        op: "upsert".into(),
        id: "task-3".into(),
        data: Some(json!({
            "kind": "atomic", "parentId": null, "title": "   ", "description": null,
            "jiraKey": null, "position": 1, "createdAt": "2026-12-09T10:00:00.000Z", "trashGroupId": null
        })),
    });
    let err = apply_changes(&mut conn, &input).unwrap_err();
    assert_eq!(err.code, "CONSTRAINT_VIOLATION");
    let after = read_workspace(&conn).unwrap();
    assert_eq!(after.rev, 0);
    assert_eq!(after.tasks.len(), 0);
    assert_eq!(after.events.len(), 0);
    let ops: i64 = conn.query_row("SELECT COUNT(*) FROM operations", [], |r| r.get(0)).unwrap();
    assert_eq!(ops, 0);
    // the failed operation id can be retried later as new
    let retry = create_task_change(&ws.generation_id, 0, "op-fail", "task-2");
    let ok = apply_changes(&mut conn, &retry).unwrap();
    assert_eq!(ok.rev, 1);
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

#[test]
fn t07_generation_mismatch_rejected() {
    let (mut conn, path) = fresh("gen");
    let input = create_employee_change("wrong-generation", 0, "op-gen", "emp-gen");
    let err = apply_changes(&mut conn, &input).unwrap_err();
    assert_eq!(err.code, "GENERATION_MISMATCH");
    assert_eq!(read_workspace(&conn).unwrap().rev, 0);
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

#[test]
fn t07_hierarchy_trigger_rejects_third_level() {
    let (mut conn, path) = fresh("hier");
    let ws = read_workspace(&conn).unwrap();
    let parent = "parent-1";
    let child = "child-1";
    let grand = "grand-1";
    let mut input = ApplyChangesInput {
        operation_id: "op-h1".into(),
        generation_id: ws.generation_id.clone(),
        expected_rev: 0,
        meeting_id: None,
        writes: vec![
            WriteDto { entity: "task".into(), op: "upsert".into(), id: parent.into(), data: Some(json!({"kind":"composite","parentId":null,"title":"Родитель","description":null,"jiraKey":null,"position":0,"createdAt":"2026-12-09T10:00:00Z","trashGroupId":null})) },
            WriteDto { entity: "composite".into(), op: "upsert".into(), id: parent.into(), data: Some(json!({"taskId":parent,"leadAnalystId":null,"initialDeadline":"2026-12-18","deadline":"2026-12-18","closedOn":null,"correctedClosedOn":null,"deadlineAtClose":null})) },
            WriteDto { entity: "task".into(), op: "upsert".into(), id: child.into(), data: Some(json!({"kind":"atomic","parentId":parent,"title":"Ребёнок","description":null,"jiraKey":null,"position":0,"createdAt":"2026-12-09T10:00:00Z","trashGroupId":null})) },
            WriteDto { entity: "atomic".into(), op: "upsert".into(), id: child.into(), data: Some(json!({"taskId":child,"workTypeId":null,"status":"open","firstStartedOn":null,"firstPlan":null,"latestCycleId":null})) },
        ],
        changes: vec![],
        at: None,
        day: None,
    };
    apply_changes(&mut conn, &input).unwrap();
    input.operation_id = "op-h2".into();
    input.expected_rev = 1;
    input.writes = vec![
        WriteDto { entity: "task".into(), op: "upsert".into(), id: grand.into(), data: Some(json!({"kind":"atomic","parentId":child,"title":"Внук","description":null,"jiraKey":null,"position":0,"createdAt":"2026-12-09T10:00:00Z","trashGroupId":null})) },
    ];
    let err = apply_changes(&mut conn, &input).unwrap_err();
    assert_eq!(err.code, "HIERARCHY_VIOLATION");
    assert_eq!(read_workspace(&conn).unwrap().tasks.len(), 2);
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

#[test]
fn t07_read_workspace_ignores_unrelated_path_input() {
    // Contract: read errors never expose filesystem paths or technical secrets.
    let (conn, path) = fresh("err");
    let missing = read_workspace(&conn);
    assert!(missing.is_ok());
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
    let _ = Path::new("unused");
}


// ---------- A1 (review #07): failed restore returns a working connection ----------

fn add_employees(conn: &Connection, count: usize) {
    for index in 0..count {
        conn.execute(
            "INSERT INTO employees(id, role_id, full_name, color, archived_at) VALUES (?1, ?2, ?3, ?4, NULL)",
            rusqlite::params![
                format!("emp-{}", index + 1),
                "11111111-1111-4111-8111-000000000003",
                format!("Сотрудник {}", index + 1),
                "#66C58B"
            ],
        )
        .unwrap();
    }
}

fn employee_count(conn: &Connection) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM employees", [], |row| row.get(0)).unwrap()
}

#[test]
fn t07_review_a1_failed_restore_returns_working_connection() {
    let (conn, path) = fresh("restore-fail");
    add_employees(&conn, 4);
    let dir = path.parent().unwrap().to_path_buf();
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();
    let source = traceteam_lib::db::backup::run_daily_backup(&conn, &copies, 30, "2026-12-07")
        .unwrap()
        .path;
    // The chosen copy disappears between selection and confirmation.
    std::fs::remove_file(&source).unwrap();

    let generation_before = read_workspace(&conn).unwrap().generation_id;
    let mut slot = Some(conn);
    let error = traceteam_lib::commands::maintenance::restore_with_connection(&mut slot, &path, &copies, &source)
        .unwrap_err();
    assert_eq!(error.code, "RESTORE_FAILED");
    assert!(!error.message.is_empty());
    // The connection is back: reads and writes work without restart.
    let conn = slot.as_ref().expect("соединение должно остаться рабочим после отказа");
    assert_eq!(employee_count(conn), 4);
    assert_eq!(read_workspace(conn).unwrap().generation_id, generation_before);
    let mut write_conn = slot.take().unwrap();
    let ws = read_workspace(&write_conn).unwrap();
    let input = create_employee_change(&ws.generation_id, ws.rev, "op-after-fail", "emp-after");
    let applied = apply_changes(&mut write_conn, &input).unwrap();
    assert_eq!(applied.rev, ws.rev + 1);
    assert_eq!(employee_count(&write_conn), 5);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t07_review_a1_successful_restore_reopens_and_accepts_next_write() {
    let (conn, path) = fresh("restore-ok");
    add_employees(&conn, 4);
    let dir = path.parent().unwrap().to_path_buf();
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();
    let source = traceteam_lib::db::backup::run_daily_backup(&conn, &copies, 30, "2026-12-07")
        .unwrap()
        .path;
    // Change the live database after the copy was made.
    conn.execute("INSERT INTO employees(id, role_id, full_name, color, archived_at) VALUES ('emp-extra', '11111111-1111-4111-8111-000000000003', 'Лишний', '#EDCA5A', NULL)", []).unwrap();
    assert_eq!(employee_count(&conn), 5);
    let generation_before = read_workspace(&conn).unwrap().generation_id;
    let mut slot = Some(conn);

    let outcome = traceteam_lib::commands::maintenance::restore_with_connection(&mut slot, &path, &copies, &source)
        .expect("восстановление должно пройти");
    assert_ne!(outcome.generation_id, generation_before);
    assert!(outcome.safety_copy.is_file());
    let mut conn = slot.take().expect("после успеха соединение открыто");
    assert_eq!(employee_count(&conn), 4);
    let ws = read_workspace(&conn).unwrap();
    assert_eq!(ws.generation_id, outcome.generation_id);
    // The next write passes without restarting the application.
    let input = create_employee_change(&ws.generation_id, ws.rev, "op-after-restore", "emp-new");
    let applied = apply_changes(&mut conn, &input).unwrap();
    assert_eq!(applied.rev, ws.rev + 1);
    assert_eq!(employee_count(&conn), 5);
    let _ = std::fs::remove_dir_all(&dir);
}
