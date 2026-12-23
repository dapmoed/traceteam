//! T20 — one-command task tree creation is persisted atomically (survives reopen, no partial writes).
use rusqlite::Connection;
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};
use traceteam_lib::db::migrate::{migrate_connection, MigrateOptions};
use traceteam_lib::db::transaction::{apply_changes, ApplyChangesInput, WriteDto};
use traceteam_lib::db::{open_connection, workspace::read_workspace};

static COUNTER: AtomicU64 = AtomicU64::new(0);

fn fresh(name: &str) -> (Connection, std::path::PathBuf) {
    let n = COUNTER.fetch_add(1, Ordering::SeqCst);
    let dir = std::env::temp_dir().join(format!("traceteam-create-{}-{}-{}", std::process::id(), n, name));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("workspace.db");
    let mut conn = open_connection(&path).unwrap();
    migrate_connection(&mut conn, Some(&path), &MigrateOptions::new("2026-12-09")).unwrap();
    (conn, path)
}

fn w(entity: &str, op: &str, id: &str, data: serde_json::Value) -> WriteDto {
    WriteDto {
        entity: entity.into(),
        op: op.into(),
        id: id.into(),
        data: Some(data),
    }
}

fn input(op_id: &str, rev: i64, generation: &str, writes: Vec<WriteDto>) -> ApplyChangesInput {
    ApplyChangesInput {
        operation_id: op_id.into(),
        generation_id: generation.into(),
        expected_rev: rev,
        meeting_id: None,
        writes,
        changes: vec![],
        at: Some("2026-12-09T10:00:00Z".into()),
        day: Some("2026-12-09".into()),
    }
}

fn employee(id: &str) -> WriteDto {
    w(
        "employee",
        "upsert",
        id,
        json!({
            "roleId": "11111111-1111-4111-8111-000000000003",
            "fullName": "Иванов Илья",
            "color": "#66C58B",
            "archivedAt": null
        }),
    )
}

fn task_dto(_id: &str, kind: &str, parent: Option<&str>, title: &str, key: Option<&str>, position: i64) -> serde_json::Value {
    json!({
        "kind": kind,
        "parentId": parent,
        "title": title,
        "description": null,
        "jiraKey": key,
        "position": position,
        "createdAt": "2026-12-09T10:00:00Z",
        "trashGroupId": null
    })
}

fn open_child_writes(id: &str, parent: &str, title: &str, cycle_id: &str, employee_id: &str, estimate: i64) -> Vec<WriteDto> {
    vec![
        w("task", "upsert", id, task_dto(id, "atomic", Some(parent), title, None, 0)),
        w(
            "atomic",
            "upsert",
            id,
            json!({
                "taskId": id,
                "workTypeId": null,
                "status": "open",
                "firstStartedOn": null,
                "firstPlan": null,
                "latestCycleId": cycle_id
            }),
        ),
        w(
            "cycle",
            "upsert",
            cycle_id,
            json!({
                "taskId": id,
                "sequence": 1,
                "employeeId": employee_id,
                "estimateMin": estimate,
                "requestedDays": null,
                "periods": [],
                "openedOn": "2026-12-09",
                "closedOn": null,
                "frozenAllocation": null
            }),
        ),
    ]
}

#[test]
fn t20_composite_tree_and_dependency_persist_in_one_command_after_reopen() {
    let (mut conn, path) = fresh("composite");
    let gen = read_workspace(&conn).unwrap().generation_id;

    let mut writes = vec![
        employee("emp-1"),
        w("task", "upsert", "root-1", task_dto("root-1", "composite", None, "Запуск модуля", Some("TT-910"), 0)),
        w(
            "composite",
            "upsert",
            "root-1",
            json!({
                "taskId": "root-1",
                "leadAnalystId": "emp-1",
                "initialDeadline": "2026-12-31",
                "deadline": "2026-12-31",
                "closedOn": null,
                "correctedClosedOn": null,
                "deadlineAtClose": null
            }),
        ),
    ];
    writes.extend(open_child_writes("child-1", "root-1", "Аналитика", "cycle-1", "emp-1", 480));
    writes.extend(open_child_writes("child-2", "root-1", "Разработка", "cycle-2", "emp-1", 960));
    writes.push(w(
        "dependency",
        "upsert",
        "dep-1",
        json!({"predecessorId": "child-1", "successorId": "child-2"}),
    ));

    let res = apply_changes(&mut conn, &input("op-tree", 0, &gen, writes)).unwrap();
    assert_eq!(res.rev, 1);
    drop(conn);

    // Reopen the database file (restart): all tree records are present together
    let conn = open_connection(&path).unwrap();
    let ws = read_workspace(&conn).unwrap();
    assert_eq!(ws.rev, 1);
    let root = ws.tasks.iter().find(|t| t.id == "root-1").expect("root task");
    assert_eq!(root.kind, "composite");
    assert_eq!(root.jira_key.as_deref(), Some("TT-910"));
    let comp = ws.composites.iter().find(|c| c.task_id == "root-1").expect("composite");
    assert_eq!(comp.lead_analyst_id.as_deref(), Some("emp-1"));
    assert_eq!(comp.deadline, "2026-12-31");
    assert_eq!(comp.initial_deadline, "2026-12-31");
    assert_eq!(ws.tasks.iter().filter(|t| t.parent_id.as_deref() == Some("root-1")).count(), 2);
    assert_eq!(ws.atomics.iter().filter(|a| a.task_id == "child-1" || a.task_id == "child-2").count(), 2);
    let c1 = ws.cycles.iter().find(|c| c.id == "cycle-1").expect("cycle-1");
    assert_eq!(c1.task_id, "child-1");
    assert_eq!(c1.estimate_min, Some(480));
    assert!(c1.periods.is_empty());
    let c2 = ws.cycles.iter().find(|c| c.id == "cycle-2").expect("cycle-2");
    assert_eq!(c2.estimate_min, Some(960));
    let dep = ws.dependencies.iter().find(|d| d.id == "dep-1").expect("dependency");
    assert_eq!(dep.predecessor_id, "child-1");
    assert_eq!(dep.successor_id, "child-2");
}

#[test]
fn t20_placed_atomic_task_with_baseline_survives_reopen() {
    let (mut conn, path) = fresh("placed");
    let gen = read_workspace(&conn).unwrap().generation_id;
    let period = json!({"id": "p-1", "start": "2026-12-14", "end": "2026-12-15", "workDays": 2, "gapBefore": 0});
    let writes = vec![
        employee("emp-1"),
        w("task", "upsert", "task-1", task_dto("task-1", "atomic", None, "Из календаря", Some("TT-940"), 0)),
        w(
            "atomic",
            "upsert",
            "task-1",
            json!({
                "taskId": "task-1",
                "workTypeId": null,
                "status": "open",
                "firstStartedOn": null,
                "firstPlan": [period],
                "latestCycleId": "cycle-1"
            }),
        ),
        w(
            "cycle",
            "upsert",
            "cycle-1",
            json!({
                "taskId": "task-1",
                "sequence": 1,
                "employeeId": "emp-1",
                "estimateMin": null,
                "requestedDays": 2,
                "periods": [period],
                "openedOn": "2026-12-09",
                "closedOn": null,
                "frozenAllocation": null
            }),
        ),
        w(
            "baseline_period",
            "upsert",
            "task-1-emp-1-2026-12-14",
            json!({
                "taskId": "task-1",
                "employeeId": "emp-1",
                "start": "2026-12-14",
                "end": "2026-12-15",
                "workDays": 2,
                "gapBefore": 0
            }),
        ),
    ];
    let res = apply_changes(&mut conn, &input("op-placed", 0, &gen, writes)).unwrap();
    assert_eq!(res.rev, 1);
    drop(conn);

    let conn = open_connection(&path).unwrap();
    let ws = read_workspace(&conn).unwrap();
    assert_eq!(ws.rev, 1);
    let cycle = ws.cycles.iter().find(|c| c.id == "cycle-1").expect("cycle");
    assert_eq!(cycle.employee_id.as_deref(), Some("emp-1"));
    assert_eq!(cycle.requested_days, Some(2));
    assert_eq!(cycle.periods.len(), 1);
    assert_eq!(cycle.periods[0].start, "2026-12-14");
    assert_eq!(cycle.periods[0].end, "2026-12-15");
    assert_eq!(cycle.periods[0].work_days, 2);
    let atomic = ws.atomics.iter().find(|a| a.task_id == "task-1").expect("atomic");
    assert_eq!(atomic.first_plan.as_ref().map(|p| p.len()), Some(1));
    let baseline: Vec<_> = ws.baseline_periods.iter().filter(|b| b.task_id == "task-1").collect();
    assert_eq!(baseline.len(), 1);
    assert_eq!(baseline[0].start, "2026-12-14");
    assert_eq!(baseline[0].work_days, 2);
    // placed atomic task is not in the backlog
    assert!(cycle.periods.iter().any(|p| p.start == "2026-12-14" && p.end == "2026-12-15"));
}

#[test]
fn t20_failed_tree_write_rolls_back_every_partial_record() {
    let (mut conn, path) = fresh("rollback");
    let gen = read_workspace(&conn).unwrap().generation_id;

    // A tree changeset whose last dependency references a missing task must fail as a whole.
    let mut bad = vec![
        employee("emp-1"),
        w("task", "upsert", "bad-root", task_dto("bad-root", "composite", None, "Сломанное дерево", None, 0)),
        w(
            "composite",
            "upsert",
            "bad-root",
            json!({
                "taskId": "bad-root",
                "leadAnalystId": null,
                "initialDeadline": "2026-12-31",
                "deadline": "2026-12-31",
                "closedOn": null,
                "correctedClosedOn": null,
                "deadlineAtClose": null
            }),
        ),
    ];
    bad.extend(open_child_writes("bad-child", "bad-root", "Ребёнок", "bad-cycle", "emp-1", 480));
    bad.push(w(
        "dependency",
        "upsert",
        "bad-dep",
        json!({"predecessorId": "bad-child", "successorId": "missing-task"}),
    ));
    let err = apply_changes(&mut conn, &input("op-bad-tree", 0, &gen, bad)).unwrap_err();
    assert!(!err.code.is_empty());

    // Composite without a valid Agreed deadline fails after its root task write as well.
    let mut no_deadline = vec![
        employee("emp-1"),
        w("task", "upsert", "nd-root", task_dto("nd-root", "composite", None, "Без срока", None, 0)),
        w(
            "composite",
            "upsert",
            "nd-root",
            json!({
                "taskId": "nd-root",
                "leadAnalystId": null,
                "initialDeadline": "not-a-date",
                "deadline": "not-a-date",
                "closedOn": null,
                "correctedClosedOn": null,
                "deadlineAtClose": null
            }),
        ),
    ];
    no_deadline.extend(open_child_writes("nd-child", "nd-root", "Ребёнок", "nd-cycle", "emp-1", 480));
    let err2 = apply_changes(&mut conn, &input("op-no-deadline", 0, &gen, no_deadline)).unwrap_err();
    assert!(!err2.code.is_empty());
    drop(conn);

    // After reopen there are no partial records; the next valid creation starts from rev 0.
    let mut conn = open_connection(&path).unwrap();
    let ws = read_workspace(&conn).unwrap();
    assert_eq!(ws.rev, 0);
    assert!(ws.tasks.is_empty());
    assert!(ws.atomics.is_empty());
    assert!(ws.composites.is_empty());
    assert!(ws.cycles.is_empty());
    assert!(ws.dependencies.is_empty());
    assert!(ws.employees.is_empty());

    let gen = ws.generation_id;
    let mut good = vec![
        employee("emp-1"),
        w("task", "upsert", "good-root", task_dto("good-root", "composite", None, "Целое дерево", None, 0)),
        w(
            "composite",
            "upsert",
            "good-root",
            json!({
                "taskId": "good-root",
                "leadAnalystId": null,
                "initialDeadline": "2026-12-31",
                "deadline": "2026-12-31",
                "closedOn": null,
                "correctedClosedOn": null,
                "deadlineAtClose": null
            }),
        ),
    ];
    good.extend(open_child_writes("good-child", "good-root", "Ребёнок", "good-cycle", "emp-1", 480));
    let res = apply_changes(&mut conn, &input("op-good-tree", 0, &gen, good)).unwrap();
    assert_eq!(res.rev, 1);
    let ws_after = read_workspace(&conn).unwrap();
    assert_eq!(ws_after.tasks.len(), 2);
    assert_eq!(ws_after.composites.len(), 1);
    assert_eq!(ws_after.atomics.len(), 1);
    assert_eq!(ws_after.cycles.len(), 1);
}
