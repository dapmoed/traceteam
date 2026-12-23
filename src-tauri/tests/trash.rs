//! T23 — trash groups, restore and retention purge in the SQLite layer.
use rusqlite::Connection;
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};
use traceteam_lib::db::migrate::{migrate_connection, MigrateOptions};
use traceteam_lib::db::transaction::{apply_changes, ApplyChangesInput, WriteDto};
use traceteam_lib::db::{open_connection, workspace::read_workspace};

static COUNTER: AtomicU64 = AtomicU64::new(0);

fn fresh(name: &str) -> (Connection, std::path::PathBuf) {
    let n = COUNTER.fetch_add(1, Ordering::SeqCst);
    let dir = std::env::temp_dir().join(format!("traceteam-trash-{}-{}-{}", std::process::id(), n, name));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("workspace.db");
    let mut conn = open_connection(&path).unwrap();
    migrate_connection(&mut conn, Some(&path), &MigrateOptions::new("2026-12-09")).unwrap();
    (conn, path)
}

fn w(entity: &str, op: &str, id: &str, data: serde_json::Value) -> WriteDto {
    WriteDto { entity: entity.into(), op: op.into(), id: id.into(), data: Some(data) }
}

fn input(op_id: &str, rev: i64, generation: &str, writes: Vec<WriteDto>) -> ApplyChangesInput {
    ApplyChangesInput {
        operation_id: op_id.into(),
        generation_id: generation.into(),
        expected_rev: rev,
        meeting_id: None,
        writes,
        changes: vec![],
        at: None,
        day: None,
    }
}

fn period(id: &str, start: &str, end: &str, work_days: i64) -> serde_json::Value {
    json!({"id":id,"start":start,"end":end,"workDays":work_days,"gapBefore":0})
}

/// Composite parent with two atomic children, one of them planned.
fn setup(conn: &mut Connection) -> String {
    let gen = read_workspace(conn).unwrap().generation_id;
    let mut writes = vec![
        w(
            "employee",
            "upsert",
            "emp-1",
            json!({
                "roleId": "11111111-1111-4111-8111-000000000003",
                "fullName": "Сидоров Пётр",
                "color": "#66C58B",
                "archivedAt": null
            }),
        ),
        w(
            "task",
            "upsert",
            "parent-1",
            json!({"kind":"composite","parentId":null,"title":"Интеграция","description":null,"jiraKey":"TT-125","position":0,"createdAt":"2026-12-01T10:00:00Z","trashGroupId":null}),
        ),
        w(
            "composite",
            "upsert",
            "parent-1",
            json!({"taskId":"parent-1","leadAnalystId":null,"initialDeadline":"2026-12-20","deadline":"2026-12-20","closedOn":null,"correctedClosedOn":null,"deadlineAtClose":null}),
        ),
        w(
            "task",
            "upsert",
            "child-1",
            json!({"kind":"atomic","parentId":"parent-1","title":"Согласование","description":null,"jiraKey":"TT-126","position":0,"createdAt":"2026-12-01T10:00:00Z","trashGroupId":null}),
        ),
        w(
            "atomic",
            "upsert",
            "child-1",
            json!({"taskId":"child-1","workTypeId":null,"status":"closed","firstStartedOn":"2026-12-07","firstPlan":[period("p1","2026-12-07","2026-12-07",1)],"latestCycleId":"cycle-1"}),
        ),
        w(
            "cycle",
            "upsert",
            "cycle-1",
            json!({"taskId":"child-1","sequence":1,"employeeId":null,"estimateMin":480,"requestedDays":null,"periods":[period("p1","2026-12-07","2026-12-07",1)],"openedOn":"2026-12-07","closedOn":"2026-12-08","frozenAllocation":null}),
        ),
        w(
            "baseline_period",
            "upsert",
            "child-1-2026-12-07",
            json!({"taskId":"child-1","employeeId":"emp-1","start":"2026-12-07","end":"2026-12-07","workDays":1,"gapBefore":0}),
        ),
        w(
            "task",
            "upsert",
            "child-2",
            json!({"kind":"atomic","parentId":"parent-1","title":"Разработка","description":null,"jiraKey":"TT-127","position":1,"createdAt":"2026-12-01T10:00:00Z","trashGroupId":null}),
        ),
        w(
            "atomic",
            "upsert",
            "child-2",
            json!({"taskId":"child-2","workTypeId":null,"status":"active","firstStartedOn":null,"firstPlan":null,"latestCycleId":null}),
        ),
        w(
            "dependency",
            "upsert",
            "dep-1",
            json!({"predecessorId":"child-1","successorId":"child-2"}),
        ),
    ];
    apply_changes(conn, &input("op-setup", 0, &gen, writes)).unwrap();
    gen
}

#[test]
fn t23_trash_group_restore_and_purge_keep_the_database_consistent() {
    let (mut conn, _path) = fresh("group");
    let gen = setup(&mut conn);

    // --- Move the child to the trash ---
    let writes = vec![
        w("trash_group", "upsert", "group-1", json!({"removedAt":"2026-12-10T10:00:00Z","rootId":"child-1"})),
        w("task", "trash", "child-1", json!({"trashGroupId":"group-1"})),
    ];
    apply_changes(&mut conn, &input("op-trash", 1, &gen, writes)).unwrap();
    let ws = read_workspace(&conn).unwrap();
    let child = ws.tasks.iter().find(|t| t.id == "child-1").unwrap();
    assert_eq!(child.trash_group_id.as_deref(), Some("group-1"));
    assert_eq!(ws.trash_groups.len(), 1);
    // The parent and the sibling are untouched.
    assert!(ws.tasks.iter().find(|t| t.id == "parent-1").unwrap().trash_group_id.is_none());
    assert!(ws.tasks.iter().find(|t| t.id == "child-2").unwrap().trash_group_id.is_none());

    // --- Restore the group ---
    let writes = vec![
        w("task", "restore", "child-1", json!({})),
        w("trash_group", "delete", "group-1", json!({})),
    ];
    apply_changes(&mut conn, &input("op-restore", 2, &gen, writes)).unwrap();
    let ws = read_workspace(&conn).unwrap();
    assert!(ws.tasks.iter().find(|t| t.id == "child-1").unwrap().trash_group_id.is_none());
    assert!(ws.trash_groups.is_empty());

    // --- Trash again and purge the expired group ---
    let writes = vec![
        w("trash_group", "upsert", "group-2", json!({"removedAt":"2026-12-10T10:00:00Z","rootId":"child-1"})),
        w("task", "trash", "child-1", json!({"trashGroupId":"group-2"})),
    ];
    apply_changes(&mut conn, &input("op-trash-2", 3, &gen, writes)).unwrap();

    let writes = vec![
        w("dependency", "delete", "dep-1", json!({})),
        w("cycle", "delete", "cycle-1", json!({})),
        w("baseline_period", "delete", "child-1", json!({})),
        w("atomic", "delete", "child-1", json!({})),
        w("task", "delete", "child-1", json!({})),
        w("trash_group", "delete", "group-2", json!({})),
    ];
    apply_changes(&mut conn, &input("op-purge", 4, &gen, writes)).unwrap();
    let ws = read_workspace(&conn).unwrap();
    assert!(!ws.tasks.iter().any(|t| t.id == "child-1"));
    assert!(!ws.atomics.iter().any(|a| a.task_id == "child-1"));
    assert!(!ws.cycles.iter().any(|c| c.id == "cycle-1"));
    assert!(ws.trash_groups.is_empty());
    // The live work of the same parent stays.
    assert!(ws.tasks.iter().any(|t| t.id == "child-2"));
    assert!(ws.tasks.iter().any(|t| t.id == "parent-1"));

    // The database has no dangling references after the purge.
    let fk: i64 = conn
        .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r.get(0))
        .unwrap();
    assert_eq!(fk, 0);
    let integrity: String = conn
        .query_row("PRAGMA integrity_check", [], |r| r.get(0))
        .unwrap();
    assert_eq!(integrity, "ok");
}

#[test]
fn t23_failed_operation_leaves_the_trash_untouched() {
    let (mut conn, _path) = fresh("rollback");
    let gen = setup(&mut conn);
    let writes = vec![
        w("trash_group", "upsert", "group-1", json!({"removedAt":"2026-12-10T10:00:00Z","rootId":"child-1"})),
        w("task", "trash", "child-1", json!({"trashGroupId":"group-1"})),
        // The child of a removed task violates the hierarchy guard: the whole operation is rolled back.
        w(
            "task",
            "upsert",
            "child-3",
            json!({"kind":"atomic","parentId":"child-1","title":"Третий уровень","description":null,"jiraKey":null,"position":0,"createdAt":"2026-12-10T10:00:00Z","trashGroupId":null}),
        ),
    ];
    let err = apply_changes(&mut conn, &input("op-bad", 1, &gen, writes)).unwrap_err();
    assert!(err.code.contains("HIERARCHY") || err.code.contains("WRITE"), "unexpected code {}", err.code);
    let ws = read_workspace(&conn).unwrap();
    assert!(ws.trash_groups.is_empty());
    assert!(ws.tasks.iter().find(|t| t.id == "child-1").unwrap().trash_group_id.is_none());
    assert!(!ws.tasks.iter().any(|t| t.id == "child-3"));
}
