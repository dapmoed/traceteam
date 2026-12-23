//! T17 — frozen allocation of closed cycles is written once and stays immutable.
use rusqlite::Connection;
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};
use traceteam_lib::db::migrate::{migrate_connection, MigrateOptions};
use traceteam_lib::db::transaction::{apply_changes, ApplyChangesInput, WriteDto};
use traceteam_lib::db::{open_connection, workspace::read_workspace};

static COUNTER: AtomicU64 = AtomicU64::new(0);

fn fresh(name: &str) -> (Connection, std::path::PathBuf) {
    let n = COUNTER.fetch_add(1, Ordering::SeqCst);
    let dir = std::env::temp_dir().join(format!("traceteam-frozen-{}-{}-{}", std::process::id(), n, name));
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
    let periods = json!([
        {"id":"p1","start":"2026-12-07","end":"2026-12-07","workDays":1,"gapBefore":0},
        {"id":"p2","start":"2026-12-09","end":"2026-12-09","workDays":1,"gapBefore":1}
    ]);
    let atomic = w(
        "atomic",
        "upsert",
        "task-1",
        json!({
            "taskId":"task-1",
            "workTypeId":null,
            "status":"active",
            "firstStartedOn":"2026-12-07",
            "firstPlan":periods,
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
            "estimateMin":1440,
            "requestedDays":null,
            "periods":periods,
            "openedOn":"2026-12-07",
            "closedOn":null,
            "frozenAllocation":null
        }),
    );
    apply_changes(conn, &input("op-setup", 0, &gen, vec![emp, task, atomic, cycle])).unwrap();
    gen
}

fn frozen_json() -> serde_json::Value {
    json!([
        {"day":"2026-12-07","minutes":480,"taskId":"task-1","cycleId":"cycle-1","employeeId":"emp-1","estimatedByDuration":false,"overflowMin":0},
        {"day":"2026-12-09","minutes":960,"taskId":"task-1","cycleId":"cycle-1","employeeId":"emp-1","estimatedByDuration":false,"overflowMin":480}
    ])
}

fn close_writes() -> Vec<WriteDto> {
    vec![
        w(
            "atomic",
            "upsert",
            "task-1",
            json!({
                "taskId":"task-1","workTypeId":null,"status":"closed",
                "firstStartedOn":"2026-12-07",
                "firstPlan":[
                    {"id":"p1","start":"2026-12-07","end":"2026-12-07","workDays":1,"gapBefore":0},
                    {"id":"p2","start":"2026-12-09","end":"2026-12-09","workDays":1,"gapBefore":1}
                ],
                "latestCycleId":"cycle-1"
            }),
        ),
        w(
            "cycle",
            "upsert",
            "cycle-1",
            json!({
                "taskId":"task-1","sequence":1,"employeeId":"emp-1","estimateMin":1440,"requestedDays":null,
                "periods":[
                    {"id":"p1","start":"2026-12-07","end":"2026-12-07","workDays":1,"gapBefore":0},
                    {"id":"p2","start":"2026-12-09","end":"2026-12-09","workDays":1,"gapBefore":1}
                ],
                "openedOn":"2026-12-07","closedOn":"2026-12-09","frozenAllocation":frozen_json()
            }),
        ),
        w("frozen_day", "upsert", "cycle-1:2026-12-07", json!({"cycleId":"cycle-1","day":"2026-12-07","employeeId":"emp-1","minutes":480,"overflowMin":0,"estimatedByDuration":false})),
        w("frozen_day", "upsert", "cycle-1:2026-12-09", json!({"cycleId":"cycle-1","day":"2026-12-09","employeeId":"emp-1","minutes":960,"overflowMin":480,"estimatedByDuration":false})),
    ]
}

#[test]
fn t17_frozen_allocation_written_once_and_immutable() {
    let (mut conn, path) = fresh("immutable");
    let gen = setup_planned_task(&mut conn);
    let rev = read_workspace(&conn).unwrap().rev;
    let first = apply_changes(&mut conn, &input("op-close-1", rev, &gen, close_writes())).unwrap();
    assert_eq!(first.rev, rev + 1);

    let ws = read_workspace(&conn).unwrap();
    let frozen: Vec<_> = ws.frozen_days.iter().filter(|f| f.get("cycleId").and_then(|v| v.as_str()) == Some("cycle-1")).collect();
    assert_eq!(frozen.len(), 2);
    let total: i64 = frozen.iter().map(|f| f.get("minutes").and_then(|v| v.as_i64()).unwrap()).sum();
    let overflow: i64 = frozen.iter().map(|f| f.get("overflowMin").and_then(|v| v.as_i64()).unwrap()).sum();
    // 24h task on Monday+Wednesday: 8h + 16h with 8h above capacity
    assert_eq!(total, 1440);
    assert_eq!(overflow, 480);
    let cycle = ws.cycles.iter().find(|c| c.id == "cycle-1").unwrap();
    assert_eq!(cycle.closed_on.as_deref(), Some("2026-12-09"));
    assert_eq!(cycle.frozen_allocation.as_ref().unwrap().len(), 2);

    // Replaying the same operation id is idempotent: same revision, no extra rows
    let replay = apply_changes(&mut conn, &input("op-close-1", rev, &gen, close_writes())).unwrap();
    assert_eq!(replay.rev, first.rev);
    let ws_replay = read_workspace(&conn).unwrap();
    assert_eq!(ws_replay.frozen_days.len(), 2);

    // Writing identical frozen days with a new operation keeps exactly one row per day
    let idempotent = apply_changes(&mut conn, &input("op-close-repeat", first.rev, &gen, close_writes())).unwrap();
    assert_eq!(idempotent.rev, first.rev + 1);
    let ws_repeat = read_workspace(&conn).unwrap();
    assert_eq!(ws_repeat.frozen_days.len(), 2);
    let total_after: i64 = ws_repeat
        .frozen_days
        .iter()
        .map(|f| f.get("minutes").and_then(|v| v.as_i64()).unwrap())
        .sum();
    assert_eq!(total_after, 1440);

    // Mutating one frozen day is rejected and rolls back all writes of the operation
    let mutate = vec![
        w(
            "task",
            "upsert",
            "task-1",
            json!({"kind":"atomic","parentId":null,"title":"Изменённое название","description":null,"jiraKey":"TT-127","position":0,"createdAt":"2026-12-01T10:00:00Z","trashGroupId":null}),
        ),
        w("frozen_day", "upsert", "cycle-1:2026-12-09", json!({"cycleId":"cycle-1","day":"2026-12-09","employeeId":"emp-1","minutes":480,"overflowMin":0,"estimatedByDuration":false})),
    ];
    let err = apply_changes(&mut conn, &input("op-mutate-frozen", idempotent.rev, &gen, mutate)).unwrap_err();
    assert_eq!(err.code, "CLOSED_CYCLE_IMMUTABLE");
    let ws_after = read_workspace(&conn).unwrap();
    assert_eq!(ws_after.rev, idempotent.rev);
    assert_eq!(ws_after.tasks[0].title, "Разработка");
    let day9 = ws_after
        .frozen_days
        .iter()
        .find(|f| f.get("day").and_then(|v| v.as_str()) == Some("2026-12-09"))
        .unwrap();
    assert_eq!(day9.get("minutes").and_then(|v| v.as_i64()), Some(960));

    // A new frozen day that is not part of the closed snapshot is rejected too
    let extra = vec![w(
        "frozen_day",
        "upsert",
        "cycle-1:2026-12-10",
        json!({"cycleId":"cycle-1","day":"2026-12-10","employeeId":"emp-1","minutes":60,"overflowMin":0,"estimatedByDuration":false}),
    )];
    let err_extra = apply_changes(&mut conn, &input("op-extra-frozen", idempotent.rev, &gen, extra)).unwrap_err();
    assert_eq!(err_extra.code, "CLOSED_CYCLE_IMMUTABLE");
    assert_eq!(read_workspace(&conn).unwrap().frozen_days.len(), 2);

    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

#[test]
fn t17_frozen_day_requires_existing_closed_cycle() {
    let (mut conn, path) = fresh("cycle-state");
    let gen = setup_planned_task(&mut conn);
    let rev = read_workspace(&conn).unwrap().rev;

    // Open cycle cannot receive frozen allocation
    let open_write = vec![w(
        "frozen_day",
        "upsert",
        "cycle-1:2026-12-07",
        json!({"cycleId":"cycle-1","day":"2026-12-07","employeeId":"emp-1","minutes":480,"overflowMin":0,"estimatedByDuration":false}),
    )];
    let err = apply_changes(&mut conn, &input("op-open-frozen", rev, &gen, open_write)).unwrap_err();
    assert_eq!(err.code, "CYCLE_NOT_CLOSED");
    assert_eq!(read_workspace(&conn).unwrap().frozen_days.len(), 0);

    // Missing cycle is reported explicitly instead of a raw FK error
    let missing_write = vec![w(
        "frozen_day",
        "upsert",
        "cycle-missing:2026-12-07",
        json!({"cycleId":"cycle-missing","day":"2026-12-07","employeeId":"emp-1","minutes":480,"overflowMin":0,"estimatedByDuration":false}),
    )];
    let err_missing = apply_changes(&mut conn, &input("op-missing-frozen", rev, &gen, missing_write)).unwrap_err();
    assert_eq!(err_missing.code, "CYCLE_NOT_FOUND");

    // After a proper closure the frozen days are stored once and read back
    apply_changes(&mut conn, &input("op-close-1", rev, &gen, close_writes())).unwrap();
    let ws = read_workspace(&conn).unwrap();
    assert_eq!(ws.frozen_days.len(), 2);
    assert_eq!(ws.cycles[0].closed_on.as_deref(), Some("2026-12-09"));

    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}
