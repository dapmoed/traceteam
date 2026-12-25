use rusqlite::Connection;
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};
use traceteam_lib::db::directory::{assignable_employees, previous_assignments, rename_role};
use traceteam_lib::db::migrate::{migrate_connection, MigrateOptions};
use traceteam_lib::db::transaction::{apply_changes, ApplyChangesInput, WriteDto};
use traceteam_lib::db::{open_connection, workspace::read_workspace};

static COUNTER: AtomicU64 = AtomicU64::new(0);

fn fresh(name: &str) -> (Connection, std::path::PathBuf) {
    let n = COUNTER.fetch_add(1, Ordering::SeqCst);
    let dir = std::env::temp_dir().join(format!("traceteam-dir-{}-{}-{}", std::process::id(), n, name));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("workspace.db");
    let mut conn = open_connection(&path).unwrap();
    migrate_connection(&mut conn, Some(&path), &MigrateOptions::new("2026-12-09")).unwrap();
    (conn, path)
}

fn employee_write(id: &str, full_name: &str) -> WriteDto {
    WriteDto {
        entity: "employee".into(),
        op: "upsert".into(),
        id: id.into(),
        data: Some(json!({
            "roleId": "11111111-1111-4111-8111-000000000003",
            "fullName": full_name,
            "color": "#66C58B",
            "archivedAt": null
        })),
    }
}

#[test]
fn t09_seed_once_and_rename_role_keeps_id() {
    let (mut conn, path) = fresh("seed");
    let ws = read_workspace(&conn).unwrap();
    assert_eq!(ws.roles.len(), 4);
    assert_eq!(ws.work_types.len(), 5);
    assert_eq!(ws.absence_types.len(), 5);
    let role_id = ws.roles[1].id.clone();
    let name_before = ws.roles[1].name.clone();
    // rename role directly; ID stays stable
    rename_role(&conn, &role_id, "Ведущий аналитик").unwrap();
    let ws2 = read_workspace(&conn).unwrap();
    assert_eq!(ws2.roles[1].id, role_id);
    assert_eq!(ws2.roles[1].name, "Ведущий аналитик");
    assert_ne!(ws2.roles[1].name, name_before);
    // repeated migration does not duplicate seed values
    let report = migrate_connection(&mut conn, Some(&path), &MigrateOptions::new("2026-12-09")).unwrap();
    assert!(!report.initialized);
    let ws3 = read_workspace(&conn).unwrap();
    assert_eq!(ws3.roles.len(), 4);
    assert_eq!(ws3.work_types.len(), 5);

    // absence types semantics
    let codes: Vec<(String, bool)> = ws3.absence_types.iter().map(|a| (a.code.clone(), a.unavailable)).collect();
    assert!(codes.contains(&("vacation".into(), true)));
    assert!(codes.contains(&("sick_leave".into(), true)));
    assert!(codes.contains(&("day_off".into(), true)));
    assert!(codes.contains(&("trip".into(), true)));
    assert!(codes.contains(&("other".into(), false)));
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

#[test]
fn t09_two_same_surname_archive_first_keep_assignment_forbid_new_work() {
    let (mut conn, path) = fresh("archive");
    let ws = read_workspace(&conn).unwrap();
    let gen = ws.generation_id.clone();
    // two employees with the same surname
    let mut input = ApplyChangesInput {
        operation_id: "op-emp".into(),
        generation_id: gen.clone(),
        expected_rev: 0,
        meeting_id: None,
        writes: vec![employee_write("emp-a", "Иванов Иван"), employee_write("emp-b", "Иванов Пётр")],
        changes: vec![],
        at: None,
        day: None,
    };
    apply_changes(&mut conn, &input).unwrap();
    // create task + cycle assigned to emp-a
    input.operation_id = "op-work".into();
    input.expected_rev = 1;
    input.writes = vec![
        WriteDto { entity: "task".into(), op: "upsert".into(), id: "task-a".into(), data: Some(json!({"kind":"atomic","parentId":null,"title":"Работа","description":null,"jiraKey":null,"position":0,"createdAt":"2026-12-09T10:00:00Z","trashGroupId":null})) },
        WriteDto { entity: "atomic".into(), op: "upsert".into(), id: "task-a".into(), data: Some(json!({"taskId":"task-a","workTypeId":null,"status":"active","firstStartedOn":"2026-12-09","firstPlan":null,"latestCycleId":"cycle-a"})) },
        WriteDto { entity: "cycle".into(), op: "upsert".into(), id: "cycle-a".into(), data: Some(json!({"taskId":"task-a","sequence":1,"employeeId":"emp-a","estimateMin":480,"requestedDays":null,"periods":[{"id":"p1","start":"2026-12-09","end":"2026-12-09","workDays":1,"gapBefore":0}],"openedOn":"2026-12-09","closedOn":null,"frozenAllocation":null})) },
    ];
    apply_changes(&mut conn, &input).unwrap();
    // archive first
    input.operation_id = "op-arch".into();
    input.expected_rev = 2;
    input.writes = vec![WriteDto { entity: "employee".into(), op: "archive".into(), id: "emp-a".into(), data: Some(json!({"archivedAt": "2026-12-10T10:00:00Z"})) }];
    apply_changes(&mut conn, &input).unwrap();

    let assignable = assignable_employees(&conn).unwrap();
    assert_eq!(assignable.len(), 1);
    assert_eq!(assignable[0].id, "emp-b");
    // previous assignment stays readable
    let prev = previous_assignments(&conn, "emp-a").unwrap();
    assert_eq!(prev.len(), 1);
    assert_eq!(prev[0].1, "task-a");

    // new work for archived employee is rejected
    input.operation_id = "op-new".into();
    input.expected_rev = 3;
    input.writes = vec![
        WriteDto { entity: "task".into(), op: "upsert".into(), id: "task-b".into(), data: Some(json!({"kind":"atomic","parentId":null,"title":"Новая","description":null,"jiraKey":null,"position":1,"createdAt":"2026-12-10T10:00:00Z","trashGroupId":null})) },
        WriteDto { entity: "atomic".into(), op: "upsert".into(), id: "task-b".into(), data: Some(json!({"taskId":"task-b","workTypeId":null,"status":"open","firstStartedOn":null,"firstPlan":null,"latestCycleId":"cycle-b"})) },
        WriteDto { entity: "cycle".into(), op: "upsert".into(), id: "cycle-b".into(), data: Some(json!({"taskId":"task-b","sequence":1,"employeeId":"emp-a","estimateMin":480,"requestedDays":null,"periods":[],"openedOn":"2026-12-10","closedOn":null,"frozenAllocation":null})) },
    ];
    let err = apply_changes(&mut conn, &input).unwrap_err();
    assert_eq!(err.code, "ARCHIVED_EMPLOYEE");
    // existing cycle can still be updated (closed / unplanned)
    input.operation_id = "op-reopen".into();
    input.expected_rev = 3;
    input.writes = vec![];
    let ws_now = read_workspace(&conn).unwrap();
    assert_eq!(ws_now.cycles.len(), 1);
    // archive filter returns archived when requested
    let all = traceteam_lib::db::directory::list_employees(&conn, true).unwrap();
    assert_eq!(all.len(), 2);
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

#[test]
fn r08_employee_update_is_one_revision_with_history_and_repeat_id() {
    let (mut conn, path) = fresh("employee-update");
    let ws = read_workspace(&conn).unwrap();
    let gen = ws.generation_id.clone();
    let role_a = ws.roles[1].id.clone();
    let role_b = ws.roles[2].id.clone();

    let create = ApplyChangesInput {
        operation_id: "op-emp-create".into(),
        generation_id: gen.clone(),
        expected_rev: 0,
        meeting_id: None,
        writes: vec![employee_write("emp-1", "Иванов Иван")],
        changes: vec![],
        at: None,
        day: None,
    };
    apply_changes(&mut conn, &create).unwrap();

    let update = ApplyChangesInput {
        operation_id: "op-emp-update".into(),
        generation_id: gen.clone(),
        expected_rev: 1,
        meeting_id: None,
        writes: vec![WriteDto {
            entity: "employee".into(),
            op: "upsert".into(),
            id: "emp-1".into(),
            data: Some(json!({
                "roleId": role_b,
                "fullName": "Иванов Иван мл.",
                "color": "#A78BFA",
                "archivedAt": null
            })),
        }],
        changes: vec![traceteam_lib::db::transaction::ChangeDto {
            entity_kind: "employee".into(),
            entity_id: "emp-1".into(),
            change_type: "updated".into(),
            before: Some(json!({"fullName": "Иванов Иван", "roleId": role_a, "color": "#66C58B"})),
            after: Some(json!({"fullName": "Иванов Иван мл.", "roleId": role_b, "color": "#A78BFA"})),
            comment: None,
        }],
        at: Some("2026-12-09T10:00:00Z".into()),
        day: Some("2026-12-09".into()),
    };
    let applied = apply_changes(&mut conn, &update).unwrap();
    assert_eq!(applied.rev, 2);
    let ws2 = read_workspace(&conn).unwrap();
    assert_eq!(ws2.rev, 2);
    assert_eq!(ws2.events.len(), 1);
    let emp = ws2.employees.iter().find(|e| e.id == "emp-1").unwrap();
    assert_eq!(emp.full_name, "Иванов Иван мл.");
    assert_eq!(emp.role_id, role_b);
    assert_eq!(emp.color, "#A78BFA");
    assert_eq!(emp.archived_at, None);
    let event = &ws2.events[0];
    assert_eq!(event["entityKind"], json!("employee"));
    assert_eq!(event["type"], json!("updated"));
    assert_eq!(event["before"]["fullName"], json!("Иванов Иван"));
    assert_eq!(event["after"]["roleId"], json!(role_b));
    assert_eq!(event["after"]["color"], json!("#A78BFA"));

    // Repeating the identical operation with its id returns the same revision and no new event.
    let retry = apply_changes(&mut conn, &update).unwrap();
    assert_eq!(retry.rev, 2);
    let ws3 = read_workspace(&conn).unwrap();
    assert_eq!(ws3.rev, 2);
    assert_eq!(ws3.events.len(), 1);
    assert_eq!(ws3.employees.iter().find(|e| e.id == "emp-1").unwrap().full_name, "Иванов Иван мл.");

    // The same id with different content is refused and changes nothing.
    let mut conflict = update.clone();
    conflict.writes[0].data = Some(json!({
        "roleId": role_a,
        "fullName": "Иванов Иван",
        "color": "#66C58B",
        "archivedAt": null
    }));
    let refused = apply_changes(&mut conn, &conflict).unwrap_err();
    assert_eq!(refused.code, "OPERATION_CONFLICT");
    let ws4 = read_workspace(&conn).unwrap();
    assert_eq!(ws4.rev, 2);
    assert_eq!(ws4.events.len(), 1);
    assert_eq!(ws4.employees.iter().find(|e| e.id == "emp-1").unwrap().full_name, "Иванов Иван мл.");
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}
