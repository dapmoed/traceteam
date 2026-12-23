//! T15 — periods validation, split persistence and baseline immutability.
use rusqlite::Connection;
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};
use traceteam_lib::db::migrate::{migrate_connection, MigrateOptions};
use traceteam_lib::db::transaction::{apply_changes, ApplyChangesInput, WriteDto};
use traceteam_lib::db::{open_connection, workspace::read_workspace};

static COUNTER: AtomicU64 = AtomicU64::new(0);

fn fresh(name: &str) -> (Connection, std::path::PathBuf) {
    let n = COUNTER.fetch_add(1, Ordering::SeqCst);
    let dir = std::env::temp_dir().join(format!("traceteam-periods-{}-{}-{}", std::process::id(), n, name));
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

fn period(id: &str, start: &str, end: &str, work_days: i64, gap_before: i64) -> serde_json::Value {
    json!({"id":id,"start":start,"end":end,"workDays":work_days,"gapBefore":gap_before})
}

fn baseline(task_id: &str, employee: &str, start: &str, end: &str, work_days: i64, gap_before: i64) -> WriteDto {
    w(
        "baseline_period",
        "upsert",
        &format!("{task_id}-{start}"),
        json!({"taskId":task_id,"employeeId":employee,"start":start,"end":end,"workDays":work_days,"gapBefore":gap_before}),
    )
}

fn employee_write() -> WriteDto {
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
    )
}

fn atomic_task(task_id: &str, cycle_id: &str) -> Vec<WriteDto> {
    vec![
        w(
            "task",
            "upsert",
            task_id,
            json!({"kind":"atomic","parentId":null,"title":"Разработка","description":null,"jiraKey":null,"position":0,"createdAt":"2026-12-01T10:00:00Z","trashGroupId":null}),
        ),
        w(
            "atomic",
            "upsert",
            task_id,
            json!({
                "taskId":task_id,
                "workTypeId":null,
                "status":"active",
                "firstStartedOn":"2026-12-07",
                "firstPlan":[period("p1","2026-12-07","2026-12-07",1,0),period("p2","2026-12-09","2026-12-09",1,1)],
                "latestCycleId":cycle_id
            }),
        ),
    ]
}

fn setup_work(conn: &mut Connection) -> String {
    let gen = read_workspace(conn).unwrap().generation_id;
    let mut writes = vec![employee_write()];
    writes.extend(atomic_task("task-1", "cycle-1"));
    writes.push(w(
        "cycle",
        "upsert",
        "cycle-1",
        json!({
            "taskId":"task-1",
            "sequence":1,
            "employeeId":"emp-1",
            "estimateMin":960,
            "requestedDays":null,
            "periods":[period("p1","2026-12-07","2026-12-07",1,0),period("p2","2026-12-09","2026-12-09",1,1)],
            "openedOn":"2026-12-07",
            "closedOn":null,
            "frozenAllocation":null
        }),
    ));
    writes.push(baseline("task-1", "emp-1", "2026-12-07", "2026-12-07", 1, 0));
    writes.push(baseline("task-1", "emp-1", "2026-12-09", "2026-12-09", 1, 1));
    apply_changes(conn, &input("op-setup", 0, &gen, writes)).unwrap();
    gen
}

fn cycle_write(periods: Vec<serde_json::Value>) -> WriteDto {
    w(
        "cycle",
        "upsert",
        "cycle-1",
        json!({
            "taskId":"task-1",
            "sequence":1,
            "employeeId":"emp-1",
            "estimateMin":960,
            "requestedDays":null,
            "periods":periods,
            "openedOn":"2026-12-07",
            "closedOn":null,
            "frozenAllocation":null
        }),
    )
}

#[test]
fn t15_two_non_overlapping_periods_valid_and_invalid_periods_rejected() {
    let (mut conn, path) = fresh("validate");
    let gen = setup_work(&mut conn);
    let ws = read_workspace(&conn).unwrap();
    let cyc = ws.cycles.iter().find(|c| c.id == "cycle-1").unwrap();
    assert_eq!(cyc.periods.len(), 2);
    assert_eq!(cyc.periods[0].id, "p1");
    assert_eq!(cyc.periods[1].start, "2026-12-09");
    assert_eq!(cyc.periods[1].gap_before, 1);

    // Shared boundary day (9 Dec in both periods) is an overlap
    let shared = vec![period("p1", "2026-12-07", "2026-12-09", 3, 0), period("p2", "2026-12-09", "2026-12-10", 2, 0)];
    let err = apply_changes(&mut conn, &input("op-shared", 1, &gen, vec![cycle_write(shared)])).unwrap_err();
    assert_eq!(err.code, "PERIOD_OVERLAP");
    // First period gap must be 0
    let first_gap = vec![period("p1", "2026-12-07", "2026-12-07", 1, 1)];
    let err = apply_changes(&mut conn, &input("op-first-gap", 1, &gen, vec![cycle_write(first_gap)])).unwrap_err();
    assert_eq!(err.code, "INVALID_PERIOD");
    // Invalid dates, reversed range, zero work days, negative gap
    for (name, bad) in [
        ("bad-date", period("p1", "2026-13-07", "2026-12-07", 1, 0)),
        ("reversed", period("p1", "2026-12-08", "2026-12-07", 1, 0)),
        ("zero-days", period("p1", "2026-12-07", "2026-12-07", 0, 0)),
        ("negative-gap", period("p1", "2026-12-07", "2026-12-07", 1, -1)),
    ] {
        let err = apply_changes(&mut conn, &input(name, 1, &gen, vec![cycle_write(vec![bad])])).unwrap_err();
        assert_eq!(err.code, "INVALID_PERIOD", "case {name}");
    }
    // Failed operations roll back completely: revision and periods are intact
    let ws_after = read_workspace(&conn).unwrap();
    assert_eq!(ws_after.rev, 1);
    let cyc_after = ws_after.cycles.iter().find(|c| c.id == "cycle-1").unwrap();
    assert_eq!(cyc_after.periods.len(), 2);

    // Invalid cycle for another task is rejected atomically (task is not created)
    let mut bad_task = atomic_task("task-b", "cycle-b");
    bad_task.push(w(
        "cycle",
        "upsert",
        "cycle-b",
        json!({
            "taskId":"task-b","sequence":1,"employeeId":null,"estimateMin":null,"requestedDays":null,
            "periods":[period("q1","2026-12-07","2026-12-09",3,0),period("q2","2026-12-09","2026-12-10",2,0)],
            "openedOn":"2026-12-07","closedOn":null,"frozenAllocation":null
        }),
    ));
    let err = apply_changes(&mut conn, &input("op-bad-task", 1, &gen, bad_task)).unwrap_err();
    assert_eq!(err.code, "PERIOD_OVERLAP");
    assert!(!read_workspace(&conn).unwrap().tasks.iter().any(|t| t.id == "task-b"));

    // Period entity upsert: overlap/boundary rejected, valid non-overlapping period added
    let overlap_period = w(
        "period",
        "upsert",
        "p3",
        json!({"cycleId":"cycle-1","start":"2026-12-08","end":"2026-12-09","workDays":2,"gapBefore":0}),
    );
    let err = apply_changes(&mut conn, &input("op-period-overlap", 1, &gen, vec![overlap_period])).unwrap_err();
    assert_eq!(err.code, "PERIOD_OVERLAP");
    let new_first = w(
        "period",
        "upsert",
        "p0",
        json!({"cycleId":"cycle-1","start":"2026-12-01","end":"2026-12-01","workDays":1,"gapBefore":1}),
    );
    let err = apply_changes(&mut conn, &input("op-period-first-gap", 1, &gen, vec![new_first])).unwrap_err();
    assert_eq!(err.code, "INVALID_PERIOD");
    let valid_period = w(
        "period",
        "upsert",
        "p3",
        json!({"cycleId":"cycle-1","start":"2026-12-14","end":"2026-12-14","workDays":1,"gapBefore":2}),
    );
    apply_changes(&mut conn, &input("op-period-valid", 1, &gen, vec![valid_period])).unwrap();
    let ws_final = read_workspace(&conn).unwrap();
    let cyc_final = ws_final.cycles.iter().find(|c| c.id == "cycle-1").unwrap();
    assert_eq!(cyc_final.periods.len(), 3);
    assert_eq!(cyc_final.periods[2].id, "p3");
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

#[test]
fn t15_baseline_fixed_once_and_unchanged_on_move_resize_split() {
    let (mut conn, path) = fresh("baseline");
    let gen = setup_work(&mut conn);
    let ws0 = read_workspace(&conn).unwrap();
    assert_eq!(ws0.baseline_periods.len(), 2);
    assert_eq!(ws0.atomics[0].first_plan.as_ref().unwrap().len(), 2);

    // Move/resize current periods without touching baseline: succeeds, baseline unchanged
    let moved_periods = vec![
        period("p1", "2026-12-07", "2026-12-08", 2, 0),
        period("p2", "2026-12-10", "2026-12-10", 1, 1),
    ];
    apply_changes(&mut conn, &input("op-move", 1, &gen, vec![cycle_write(moved_periods)])).unwrap();
    let ws1 = read_workspace(&conn).unwrap();
    let cyc1 = ws1.cycles.iter().find(|c| c.id == "cycle-1").unwrap();
    assert_eq!(cyc1.periods[0].end, "2026-12-08");
    assert_eq!(cyc1.periods[1].start, "2026-12-10");
    assert_eq!(ws1.baseline_periods.len(), 2);
    let mut base_pairs: Vec<(String, String)> = ws1
        .baseline_periods
        .iter()
        .map(|b| (b.start.clone(), b.end.clone()))
        .collect();
    base_pairs.sort();
    assert_eq!(
        base_pairs,
        vec![("2026-12-07".to_string(), "2026-12-07".to_string()), ("2026-12-09".to_string(), "2026-12-09".to_string())]
    );
    assert_eq!(ws1.atomics[0].first_plan.as_ref().unwrap()[0].start, "2026-12-07");

    // Attempt to rewrite baseline (even together with a cycle change) fails and rolls back everything
    let back_periods = vec![
        period("p1", "2026-12-07", "2026-12-07", 1, 0),
        period("p2", "2026-12-09", "2026-12-09", 1, 1),
    ];
    let bad = vec![
        cycle_write(back_periods),
        baseline("task-1", "emp-1", "2026-12-07", "2026-12-08", 2, 0),
        baseline("task-1", "emp-1", "2026-12-09", "2026-12-09", 1, 1),
    ];
    let err = apply_changes(&mut conn, &input("op-baseline-change", 2, &gen, bad)).unwrap_err();
    assert_eq!(err.code, "BASELINE_IMMUTABLE");
    let ws_after_err = read_workspace(&conn).unwrap();
    assert_eq!(ws_after_err.rev, 2);
    let cyc_after_err = ws_after_err.cycles.iter().find(|c| c.id == "cycle-1").unwrap();
    assert_eq!(cyc_after_err.periods[0].end, "2026-12-08"); // rolled back
    assert_eq!(ws_after_err.baseline_periods.len(), 2);

    // Repeating the identical baseline set is idempotent (no duplicates)
    let repeat = vec![
        baseline("task-1", "emp-1", "2026-12-07", "2026-12-07", 1, 0),
        baseline("task-1", "emp-1", "2026-12-09", "2026-12-09", 1, 1),
    ];
    apply_changes(&mut conn, &input("op-baseline-repeat", 2, &gen, repeat)).unwrap();
    let ws2 = read_workspace(&conn).unwrap();
    assert_eq!(ws2.baseline_periods.len(), 2);

    // Split persistence: three non-overlapping periods, baseline still original
    let split_periods = vec![
        period("p1", "2026-12-07", "2026-12-07", 1, 0),
        period("p1b", "2026-12-08", "2026-12-08", 1, 0),
        period("p2", "2026-12-10", "2026-12-10", 1, 1),
    ];
    apply_changes(&mut conn, &input("op-split", 3, &gen, vec![cycle_write(split_periods)])).unwrap();
    let ws3 = read_workspace(&conn).unwrap();
    let cyc3 = ws3.cycles.iter().find(|c| c.id == "cycle-1").unwrap();
    assert_eq!(cyc3.periods.len(), 3);
    assert_eq!(cyc3.estimate_min, Some(960));
    assert_eq!(ws3.baseline_periods.len(), 2);
    let mut base_pairs3: Vec<(String, String)> = ws3
        .baseline_periods
        .iter()
        .map(|b| (b.start.clone(), b.end.clone()))
        .collect();
    base_pairs3.sort();
    assert_eq!(
        base_pairs3,
        vec![("2026-12-07".to_string(), "2026-12-07".to_string()), ("2026-12-09".to_string(), "2026-12-09".to_string())]
    );
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}
