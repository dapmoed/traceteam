//! T13 — closing freezes allocation, reopening starts a new cycle and keeps history.
use rusqlite::Connection;
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};
use traceteam_lib::db::migrate::{migrate_connection, MigrateOptions};
use traceteam_lib::db::transaction::{apply_changes, ApplyChangesInput, ChangeDto, WriteDto};
use traceteam_lib::db::{open_connection, workspace::read_workspace};

static COUNTER: AtomicU64 = AtomicU64::new(0);

fn fresh(name: &str) -> (Connection, std::path::PathBuf) {
    let n = COUNTER.fetch_add(1, Ordering::SeqCst);
    let dir = std::env::temp_dir().join(format!("traceteam-cycles-{}-{}-{}", std::process::id(), n, name));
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

fn input(op_id: &str, rev: i64, generation: &str, writes: Vec<WriteDto>, changes: Vec<ChangeDto>) -> ApplyChangesInput {
    ApplyChangesInput {
        operation_id: op_id.into(),
        generation_id: generation.into(),
        expected_rev: rev,
        meeting_id: None,
        writes,
        changes,
        at: None,
        day: None,
    }
}

fn status_change(before: &str, after_json: serde_json::Value, comment: Option<&str>) -> ChangeDto {
    ChangeDto {
        entity_kind: "atomic".into(),
        entity_id: "task-1".into(),
        change_type: "status_changed".into(),
        before: Some(json!({"status": before})),
        after: Some(after_json),
        comment: comment.map(|c| c.into()),
    }
}

fn setup_planned_task(conn: &mut Connection) -> String {
    let gen = read_workspace(conn).unwrap().generation_id;
    let emp = w(
        "employee",
        "upsert",
        "emp-1",
        json!({
            "roleId": "11111111-1111-4111-8111-000000000003",
            "fullName": "Сидоров Пётр",
            "color": "#66C58B",
            "archivedAt": null
        }),
    );
    let task = w(
        "task",
        "upsert",
        "task-1",
        json!({"kind":"atomic","parentId":null,"title":"Разработка","description":null,"jiraKey":"TT-127","position":0,"createdAt":"2026-12-01T10:00:00Z","trashGroupId":null}),
    );
    let first_plan = json!([{"id":"p1","start":"2026-12-07","end":"2026-12-09","workDays":3,"gapBefore":0}]);
    let atomic = w(
        "atomic",
        "upsert",
        "task-1",
        json!({
            "taskId":"task-1",
            "workTypeId":null,
            "status":"active",
            "firstStartedOn":"2026-12-07",
            "firstPlan":first_plan,
            "latestCycleId":"cycle-1"
        }),
    );
    let cycle = w(
        "cycle",
        "upsert",
        "cycle-1",
        json!({
            "taskId":"task-1",
            "sequence":1,
            "employeeId":"emp-1",
            "estimateMin":960,
            "requestedDays":null,
            "periods":[{"id":"p1","start":"2026-12-07","end":"2026-12-09","workDays":3,"gapBefore":0}],
            "openedOn":"2026-12-07",
            "closedOn":null,
            "frozenAllocation":null
        }),
    );
    apply_changes(conn, &input("op-setup", 0, &gen, vec![emp, task, atomic, cycle], vec![])).unwrap();
    gen
}

#[test]
fn t13_close_freezes_plan_and_reopen_keeps_history() {
    let (mut conn, path) = fresh("history");
    let gen = setup_planned_task(&mut conn);
    let ws = read_workspace(&conn).unwrap();
    assert_eq!(ws.cycles.len(), 1);
    assert_eq!(ws.atomics[0].first_started_on.as_deref(), Some("2026-12-07"));

    // Close the planned cycle: snapshot assignment, periods, estimate and frozen allocation
    let frozen = json!([
        {"day":"2026-12-07","minutes":480,"taskId":"task-1","cycleId":"cycle-1","employeeId":"emp-1","estimatedByDuration":false,"overflowMin":0},
        {"day":"2026-12-08","minutes":480,"taskId":"task-1","cycleId":"cycle-1","employeeId":"emp-1","estimatedByDuration":false,"overflowMin":0},
        {"day":"2026-12-09","minutes":0,"taskId":"task-1","cycleId":"cycle-1","employeeId":"emp-1","estimatedByDuration":false,"overflowMin":0}
    ]);
    let close_writes = vec![
        w(
            "atomic",
            "upsert",
            "task-1",
            json!({
                "taskId":"task-1","workTypeId":null,"status":"closed",
                "firstStartedOn":"2026-12-07",
                "firstPlan":[{"id":"p1","start":"2026-12-07","end":"2026-12-09","workDays":3,"gapBefore":0}],
                "latestCycleId":"cycle-1"
            }),
        ),
        w(
            "cycle",
            "upsert",
            "cycle-1",
            json!({
                "taskId":"task-1","sequence":1,"employeeId":"emp-1","estimateMin":960,"requestedDays":null,
                "periods":[{"id":"p1","start":"2026-12-07","end":"2026-12-09","workDays":3,"gapBefore":0}],
                "openedOn":"2026-12-07","closedOn":"2026-12-09","frozenAllocation":frozen
            }),
        ),
        w("frozen_day", "upsert", "cycle-1:2026-12-07", json!({"cycleId":"cycle-1","day":"2026-12-07","employeeId":"emp-1","minutes":480,"overflowMin":0,"estimatedByDuration":false})),
        w("frozen_day", "upsert", "cycle-1:2026-12-08", json!({"cycleId":"cycle-1","day":"2026-12-08","employeeId":"emp-1","minutes":480,"overflowMin":0,"estimatedByDuration":false})),
        w("frozen_day", "upsert", "cycle-1:2026-12-09", json!({"cycleId":"cycle-1","day":"2026-12-09","employeeId":"emp-1","minutes":0,"overflowMin":0,"estimatedByDuration":false})),
    ];
    let changes = vec![
        status_change("active", json!({"status":"closed"}), None),
        ChangeDto {
            entity_kind: "cycle".into(),
            entity_id: "cycle-1".into(),
            change_type: "closed".into(),
            before: Some(json!({"closedOn": null})),
            after: Some(json!({"closedOn": "2026-12-09"})),
            comment: None,
        },
    ];
    apply_changes(&mut conn, &input("op-close-1", 1, &gen, close_writes, changes)).unwrap();

    let ws_closed = read_workspace(&conn).unwrap();
    assert_eq!(ws_closed.atomics[0].status, "closed");
    assert_eq!(ws_closed.cycles[0].closed_on.as_deref(), Some("2026-12-09"));
    assert_eq!(ws_closed.cycles[0].employee_id.as_deref(), Some("emp-1"));
    assert_eq!(ws_closed.cycles[0].estimate_min, Some(960));
    assert_eq!(ws_closed.frozen_days.len(), 3);
    assert!(ws_closed.cycles[0].frozen_allocation.is_some());

    // Closed cycles and their frozen allocation are immutable
    let mutate_closed = vec![w(
        "cycle",
        "upsert",
        "cycle-1",
        json!({
            "taskId":"task-1","sequence":1,"employeeId":"emp-1","estimateMin":960,"requestedDays":null,
            "periods":[{"id":"p1","start":"2026-12-07","end":"2026-12-08","workDays":2,"gapBefore":0}],
            "openedOn":"2026-12-07","closedOn":"2026-12-09","frozenAllocation":frozen
        }),
    )];
    let err = apply_changes(&mut conn, &input("op-mutate-periods", 2, &gen, mutate_closed, vec![])).unwrap_err();
    assert_eq!(err.code, "CLOSED_CYCLE_IMMUTABLE");

    let frozen_err = apply_changes(
        &mut conn,
        &input(
            "op-mutate-frozen",
            2,
            &gen,
            vec![w("frozen_day", "upsert", "cycle-1:2026-12-07", json!({"cycleId":"cycle-1","day":"2026-12-07","employeeId":"emp-1","minutes":240,"overflowMin":0,"estimatedByDuration":false}))],
            vec![],
        ),
    )
    .unwrap_err();
    assert_eq!(frozen_err.code, "CLOSED_CYCLE_IMMUTABLE");

    // Reopen: new empty cycle with the same taskId, previous closed cycle stays
    let reopen_writes = vec![
        w(
            "atomic",
            "upsert",
            "task-1",
            json!({
                "taskId":"task-1","workTypeId":null,"status":"open",
                "firstStartedOn":"2026-12-07",
                "firstPlan":[{"id":"p1","start":"2026-12-07","end":"2026-12-09","workDays":3,"gapBefore":0}],
                "latestCycleId":"cycle-2"
            }),
        ),
        w(
            "cycle",
            "upsert",
            "cycle-2",
            json!({
                "taskId":"task-1","sequence":2,"employeeId":null,"estimateMin":null,"requestedDays":null,
                "periods":[],"openedOn":"2026-12-10","closedOn":null,"frozenAllocation":null
            }),
        ),
    ];
    let reopen_changes = vec![
        status_change("closed", json!({"status":"open","cycleId":"cycle-2"}), Some("Возврат на доработку")),
        ChangeDto {
            entity_kind: "cycle".into(),
            entity_id: "cycle-2".into(),
            change_type: "created".into(),
            before: None,
            after: Some(json!({"taskId":"task-1","sequence":2,"openedOn":"2026-12-10"})),
            comment: None,
        },
    ];
    apply_changes(&mut conn, &input("op-reopen-1", 2, &gen, reopen_writes, reopen_changes)).unwrap();

    let ws_reopened = read_workspace(&conn).unwrap();
    assert_eq!(ws_reopened.atomics.len(), 1);
    assert_eq!(ws_reopened.tasks.len(), 1);
    assert_eq!(ws_reopened.atomics[0].status, "open");
    assert_eq!(ws_reopened.atomics[0].latest_cycle_id.as_deref(), Some("cycle-2"));
    assert_eq!(ws_reopened.cycles.len(), 2);
    let old_cycle = ws_reopened.cycles.iter().find(|c| c.id == "cycle-1").unwrap();
    assert_eq!(old_cycle.closed_on.as_deref(), Some("2026-12-09"));
    assert_eq!(old_cycle.employee_id.as_deref(), Some("emp-1"));
    assert_eq!(old_cycle.periods.len(), 1);
    assert!(old_cycle.frozen_allocation.is_some());
    let new_cycle = ws_reopened.cycles.iter().find(|c| c.id == "cycle-2").unwrap();
    assert_eq!(new_cycle.sequence, 2);
    assert_eq!(new_cycle.employee_id, None);
    assert_eq!(new_cycle.estimate_min, None);
    assert!(new_cycle.periods.is_empty());
    assert_eq!(new_cycle.opened_on, "2026-12-10");
    assert_eq!(new_cycle.closed_on, None);
    assert!(new_cycle.frozen_allocation.is_none());
    // Frozen days of the old cycle remain intact; the new empty cycle has none
    assert_eq!(
        ws_reopened.frozen_days.iter().filter(|f| f.get("cycleId").and_then(|v| v.as_str()) == Some("cycle-1")).count(),
        3
    );
    assert_eq!(
        ws_reopened.frozen_days.iter().filter(|f| f.get("cycleId").and_then(|v| v.as_str()) == Some("cycle-2")).count(),
        0
    );
    // First plan is preserved
    assert!(ws_reopened.atomics[0].first_plan.is_some());

    // Second closure of the same task: the new cycle is closed, old closure stays
    let close_second = vec![
        w(
            "atomic",
            "upsert",
            "task-1",
            json!({
                "taskId":"task-1","workTypeId":null,"status":"closed",
                "firstStartedOn":"2026-12-07",
                "firstPlan":[{"id":"p1","start":"2026-12-07","end":"2026-12-09","workDays":3,"gapBefore":0}],
                "latestCycleId":"cycle-2"
            }),
        ),
        w(
            "cycle",
            "upsert",
            "cycle-2",
            json!({
                "taskId":"task-1","sequence":2,"employeeId":null,"estimateMin":null,"requestedDays":null,
                "periods":[],"openedOn":"2026-12-10","closedOn":"2026-12-11","frozenAllocation":null
            }),
        ),
    ];
    let second_changes = vec![status_change("open", json!({"status":"closed"}), None)];
    apply_changes(&mut conn, &input("op-close-2", 3, &gen, close_second, second_changes)).unwrap();
    let ws_final = read_workspace(&conn).unwrap();
    assert_eq!(ws_final.atomics.len(), 1);
    assert_eq!(ws_final.atomics[0].status, "closed");
    assert_eq!(ws_final.cycles.len(), 2);
    let closed1 = ws_final.cycles.iter().find(|c| c.id == "cycle-1").unwrap();
    let closed2 = ws_final.cycles.iter().find(|c| c.id == "cycle-2").unwrap();
    assert_eq!(closed1.closed_on.as_deref(), Some("2026-12-09"));
    assert_eq!(closed2.closed_on.as_deref(), Some("2026-12-11"));
    // Events: both closures and one return are kept in the journal
    let conn_ref = &conn;
    let mut stmt = conn_ref
        .prepare("SELECT COUNT(*) FROM events WHERE entity_kind = 'atomic' AND entity_id = 'task-1' AND type = 'status_changed' AND json_extract(after, '$.status') = 'closed'")
        .unwrap();
    let closes: i64 = stmt.query_row([], |r| r.get(0)).unwrap();
    assert_eq!(closes, 2);
    let mut stmt2 = conn_ref
        .prepare("SELECT COUNT(*) FROM events WHERE entity_kind = 'atomic' AND entity_id = 'task-1' AND type = 'status_changed' AND json_extract(before, '$.status') = 'closed'")
        .unwrap();
    let returns: i64 = stmt2.query_row([], |r| r.get(0)).unwrap();
    assert_eq!(returns, 1);
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

#[test]
fn t13_single_executor_allows_new_cycle_only_after_close() {
    let (mut conn, path) = fresh("executor");
    let gen = setup_planned_task(&mut conn);

    // While cycle-1 is open with an assignee, another open cycle with an assignee is rejected
    let second_open = vec![w(
        "cycle",
        "upsert",
        "cycle-dup",
        json!({
            "taskId":"task-1","sequence":2,"employeeId":"emp-1","estimateMin":480,"requestedDays":null,
            "periods":[],"openedOn":"2026-12-09","closedOn":null,"frozenAllocation":null
        }),
    )];
    let err = apply_changes(&mut conn, &input("op-second-open", 1, &gen, second_open, vec![])).unwrap_err();
    assert_eq!(err.code, "SECOND_EXECUTOR");

    // After the first cycle is closed, a new open cycle is allowed (idle first, then assigned)
    let close_first = vec![
        w(
            "cycle",
            "upsert",
            "cycle-1",
            json!({
                "taskId":"task-1","sequence":1,"employeeId":"emp-1","estimateMin":960,"requestedDays":null,
                "periods":[{"id":"p1","start":"2026-12-07","end":"2026-12-09","workDays":3,"gapBefore":0}],
                "openedOn":"2026-12-07","closedOn":"2026-12-09","frozenAllocation":[]
            }),
        ),
        w(
            "cycle",
            "upsert",
            "cycle-2",
            json!({
                "taskId":"task-1","sequence":2,"employeeId":null,"estimateMin":null,"requestedDays":null,
                "periods":[],"openedOn":"2026-12-10","closedOn":null,"frozenAllocation":null
            }),
        ),
    ];
    apply_changes(&mut conn, &input("op-close-open", 1, &gen, close_first, vec![])).unwrap();
    // Assign the reopened cycle to another executor while old closed cycle stays with the first
    let assign_new = vec![w(
        "cycle",
        "upsert",
        "cycle-2",
        json!({
            "taskId":"task-1","sequence":2,"employeeId":"emp-2","estimateMin":480,"requestedDays":null,
            "periods":[],"openedOn":"2026-12-10","closedOn":null,"frozenAllocation":null
        }),
    )];
    // emp-2 does not exist yet: FK error, create it first
    let emp2 = w(
        "employee",
        "upsert",
        "emp-2",
        json!({
            "roleId": "11111111-1111-4111-8111-000000000003",
            "fullName": "Иванов Илья",
            "color": "#F59799",
            "archivedAt": null
        }),
    );
    let err = apply_changes(&mut conn, &input("op-assign-new", 2, &gen, assign_new.clone(), vec![])).unwrap_err();
    assert_eq!(err.code, "EMPLOYEE_NOT_FOUND");
    let mut with_emp = vec![emp2];
    with_emp.extend(assign_new);
    apply_changes(&mut conn, &input("op-assign-new-emp", 2, &gen, with_emp, vec![])).unwrap();
    let ws = read_workspace(&conn).unwrap();
    let c1 = ws.cycles.iter().find(|c| c.id == "cycle-1").unwrap();
    let c2 = ws.cycles.iter().find(|c| c.id == "cycle-2").unwrap();
    assert_eq!(c1.employee_id.as_deref(), Some("emp-1"));
    assert_eq!(c2.employee_id.as_deref(), Some("emp-2"));
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}
