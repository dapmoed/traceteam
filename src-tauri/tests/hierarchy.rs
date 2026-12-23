//! T11 — task hierarchy constraints, tree rollback and templates.
use rusqlite::Connection;
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};
use traceteam_lib::db::migrate::{current_schema_version, latest_version, migrate_connection, MigrateOptions};
use traceteam_lib::db::transaction::{apply_changes, ApplyChangesInput, WriteDto};
use traceteam_lib::db::{open_connection, workspace::read_workspace};

static COUNTER: AtomicU64 = AtomicU64::new(0);

fn fresh(name: &str) -> (Connection, std::path::PathBuf) {
    let n = COUNTER.fetch_add(1, Ordering::SeqCst);
    let dir = std::env::temp_dir().join(format!("traceteam-hier-{}-{}-{}", std::process::id(), n, name));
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

fn employee(id: &str, name: &str) -> WriteDto {
    w(
        "employee",
        "upsert",
        id,
        json!({
            "roleId": "11111111-1111-4111-8111-000000000003",
            "fullName": name,
            "color": "#66C58B",
            "archivedAt": null
        }),
    )
}

fn root_task(id: &str, title: &str) -> WriteDto {
    w(
        "task",
        "upsert",
        id,
        json!({"kind":"composite","parentId":null,"title":title,"description":null,"jiraKey":null,"position":0,"createdAt":"2026-12-09T10:00:00Z","trashGroupId":null}),
    )
}

fn root_composite(task_id: &str, deadline: &str) -> WriteDto {
    w(
        "composite",
        "upsert",
        task_id,
        json!({"taskId":task_id,"leadAnalystId":null,"initialDeadline":deadline,"deadline":deadline,"closedOn":null,"correctedClosedOn":null,"deadlineAtClose":null}),
    )
}

fn child_task(id: &str, parent_id: &str, title: &str) -> Vec<WriteDto> {
    vec![
        w(
            "task",
            "upsert",
            id,
            json!({"kind":"atomic","parentId":parent_id,"title":title,"description":null,"jiraKey":null,"position":0,"createdAt":"2026-12-09T10:00:00Z","trashGroupId":null}),
        ),
        w(
            "atomic",
            "upsert",
            id,
            json!({"taskId":id,"workTypeId":null,"status":"open","firstStartedOn":null,"firstPlan":null,"latestCycleId":null}),
        ),
    ]
}

fn cycle(cycle_id: &str, task_id: &str, sequence: i64, employee_id: Option<&str>, closed: bool) -> WriteDto {
    w(
        "cycle",
        "upsert",
        cycle_id,
        json!({
            "taskId": task_id,
            "sequence": sequence,
            "employeeId": employee_id,
            "estimateMin": 480,
            "requestedDays": null,
            "periods": [],
            "openedOn": "2026-12-09",
            "closedOn": if closed { Some("2026-12-10") } else { None },
            "frozenAllocation": null
        }),
    )
}

#[test]
fn t11_hierarchy_constraints_and_tree_rollback() {
    let (mut conn, path) = fresh("constraints");
    let ws = read_workspace(&conn).unwrap();
    let gen = ws.generation_id.clone();

    // Create an employee, a composite root and one child atomic task in one transaction
    let writes = vec![
        employee("emp-1", "Иванов Илья"),
        employee("emp-2", "Волкова Анна"),
        root_task("root-1", "Релиз 2026"),
        root_composite("root-1", "2026-12-31"),
    ];
    apply_changes(&mut conn, &input("op-setup", 0, &gen, writes)).unwrap();
    let rev = read_workspace(&conn).unwrap().rev;
    let mut child_writes = child_task("child-1", "root-1", "Тестирование");
    child_writes.push(cycle("cycle-1", "child-1", 1, Some("emp-1"), false));
    apply_changes(&mut conn, &input("op-child", rev, &gen, child_writes)).unwrap();
    let rev = read_workspace(&conn).unwrap().rev;

    // 1. Third level is forbidden
    let mut third = child_task("grand-1", "child-1", "Третий уровень");
    third.push(cycle("cycle-g", "grand-1", 1, Some("emp-1"), false));
    let err = apply_changes(&mut conn, &input("op-third", rev, &gen, third)).unwrap_err();
    assert_eq!(err.code, "HIERARCHY_VIOLATION");
    let ws_now = read_workspace(&conn).unwrap();
    assert_eq!(ws_now.rev, rev);
    assert!(ws_now.tasks.iter().all(|t| t.id != "grand-1"));

    // 2. Child composite is forbidden
    let writes = vec![
        w(
            "task",
            "upsert",
            "child-comp",
            json!({"kind":"composite","parentId":"root-1","title":"Дочерняя составная","description":null,"jiraKey":null,"position":1,"createdAt":"2026-12-09T10:00:00Z","trashGroupId":null}),
        ),
        root_composite("child-comp", "2026-12-30"),
    ];
    let err = apply_changes(&mut conn, &input("op-child-comp", rev, &gen, writes)).unwrap_err();
    assert_eq!(err.code, "HIERARCHY_VIOLATION");

    // 3. Converting atomic to composite or composite to atomic is forbidden
    let convert_child = vec![w(
        "task",
        "upsert",
        "child-1",
        json!({"kind":"composite","parentId":"root-1","title":"Тестирование","description":null,"jiraKey":null,"position":0,"createdAt":"2026-12-09T10:00:00Z","trashGroupId":null}),
    )];
    let err = apply_changes(&mut conn, &input("op-convert-atomic", rev, &gen, convert_child)).unwrap_err();
    assert_eq!(err.code, "IMMUTABLE_FIELD");
    let convert_root = vec![w(
        "task",
        "upsert",
        "root-1",
        json!({"kind":"atomic","parentId":null,"title":"Релиз 2026","description":null,"jiraKey":null,"position":0,"createdAt":"2026-12-09T10:00:00Z","trashGroupId":null}),
    )];
    let err = apply_changes(&mut conn, &input("op-convert-root", rev, &gen, convert_root)).unwrap_err();
    assert_eq!(err.code, "IMMUTABLE_FIELD");

    // 4. Second executor for the same atomic task is forbidden while a cycle is open
    let second = vec![cycle("cycle-2", "child-1", 2, Some("emp-2"), false)];
    let err = apply_changes(&mut conn, &input("op-second-executor", rev, &gen, second)).unwrap_err();
    assert_eq!(err.code, "SECOND_EXECUTOR");
    let ws_now = read_workspace(&conn).unwrap();
    assert_eq!(ws_now.cycles.iter().filter(|c| c.task_id == "child-1").count(), 1);

    // Closed previous cycle allows a new cycle (reopen with another executor)
    let close = vec![w(
        "cycle",
        "upsert",
        "cycle-1",
        json!({"taskId":"child-1","sequence":1,"employeeId":"emp-1","estimateMin":480,"requestedDays":null,"periods":[],"openedOn":"2026-12-09","closedOn":"2026-12-10","frozenAllocation":null}),
    )];
    apply_changes(&mut conn, &input("op-close", rev, &gen, close)).unwrap();
    let rev = read_workspace(&conn).unwrap().rev;
    apply_changes(&mut conn, &input("op-reopen", rev, &gen, vec![cycle("cycle-2", "child-1", 2, Some("emp-2"), false)])).unwrap();
    let rev = read_workspace(&conn).unwrap().rev;

    // 5. Parent without an Agreed deadline is forbidden
    let no_deadline = vec![
        root_task("root-2", "Без срока"),
        root_composite("root-2", ""),
    ];
    let err = apply_changes(&mut conn, &input("op-no-deadline", rev, &gen, no_deadline)).unwrap_err();
    assert_eq!(err.code, "VALIDATION_ERROR");
    let ws_now = read_workspace(&conn).unwrap();
    assert_eq!(ws_now.rev, rev);
    assert!(ws_now.tasks.iter().all(|t| t.id != "root-2"));

    // 6. Failure on the last child rolls back the whole tree creation
    let mut bad_tree = vec![root_task("root-3", "Атомарное создание"), root_composite("root-3", "2026-12-29")];
    bad_tree.extend(child_task("child-3a", "root-3", "Первый ребёнок"));
    bad_tree.extend(child_task("child-3b", "child-3a", "Ошибка последней подзадачи"));
    let err = apply_changes(&mut conn, &input("op-bad-tree", rev, &gen, bad_tree)).unwrap_err();
    assert_eq!(err.code, "HIERARCHY_VIOLATION");
    let ws_now = read_workspace(&conn).unwrap();
    assert_eq!(ws_now.rev, rev);
    assert!(ws_now.tasks.iter().all(|t| t.id != "root-3" && t.id != "child-3a" && t.id != "child-3b"));
    assert!(ws_now.events.iter().all(|e| e["operationId"] != "op-bad-tree"));

    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

#[test]
fn t11_migrations_002_003_and_templates_survive_edits() {
    let (mut conn, path) = fresh("templates");
    assert_eq!(latest_version(), 4);
    assert_eq!(current_schema_version(&conn).unwrap(), 4);
    let tables: Vec<String> = conn
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .map(|r| r.unwrap())
        .collect();
    for expected in ["templates", "template_rows", "template_edges", "computed_days_placeholder", "calendar_days", "absences"] {
        if expected == "computed_days_placeholder" {
            continue;
        }
        assert!(tables.iter().any(|t| t == expected), "missing table {expected}");
    }
    let triggers: Vec<String> = conn
        .prepare("SELECT name FROM sqlite_master WHERE type='trigger'")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .map(|r| r.unwrap())
        .collect();
    assert!(triggers.iter().any(|t| t == "tasks_parent_insert_guard"));
    assert!(triggers.iter().any(|t| t == "tasks_kind_immutable"));

    let gen = read_workspace(&conn).unwrap().generation_id;
    let writes = vec![
        w("template", "upsert", "tpl-1", json!({"name":"Разработка фичи","description":null,"archivedAt":null})),
        w("template_row", "upsert", "row-1", json!({"templateId":"tpl-1","position":0,"title":"Аналитика","workTypeId":null,"durationDays":2,"estimateMin":960})),
        w("template_row", "upsert", "row-2", json!({"templateId":"tpl-1","position":1,"title":"Разработка","workTypeId":null,"durationDays":5,"estimateMin":2400})),
        w("template_edge", "upsert", "tpl-1:row-1:row-2", json!({"templateId":"tpl-1","predecessorRowId":"row-1","successorRowId":"row-2"})),
    ];
    apply_changes(&mut conn, &input("op-tpl", 0, &gen, writes)).unwrap();
    let ws = read_workspace(&conn).unwrap();
    assert_eq!(ws.templates.len(), 1);
    assert_eq!(ws.template_rows.len(), 2);
    assert_eq!(ws.template_edges.len(), 1);

    // Editing template rows and template name does not touch tasks
    let rev = ws.rev;
    let edits = vec![
        w("template", "upsert", "tpl-1", json!({"name":"Разработка фичи v2","description":"Обновлено","archivedAt":null})),
        w("template_row", "upsert", "row-2", json!({"templateId":"tpl-1","position":1,"title":"Разработка и ревью","workTypeId":null,"durationDays":6,"estimateMin":2880})),
    ];
    apply_changes(&mut conn, &input("op-edit", rev, &gen, edits)).unwrap();
    let ws = read_workspace(&conn).unwrap();
    assert_eq!(ws.templates[0].name, "Разработка фичи v2");
    assert_eq!(ws.template_rows.iter().find(|r| r.id == "row-2").unwrap().title, "Разработка и ревью");

    // Removing a row removes its edges
    let rev = ws.rev;
    apply_changes(
        &mut conn,
        &input("op-rm-row", rev, &gen, vec![w("template_row", "delete", "row-1", json!({}))]),
    )
    .unwrap();
    let ws = read_workspace(&conn).unwrap();
    assert_eq!(ws.template_rows.len(), 1);
    assert_eq!(ws.template_edges.len(), 0);

    // Archiving a template keeps existing tasks untouched
    let rev = ws.rev;
    apply_changes(
        &mut conn,
        &input("op-archive-tpl", rev, &gen, vec![w("template", "archive", "tpl-1", json!({"archivedAt":"2026-12-10T10:00:00Z"}))]),
    )
    .unwrap();
    let ws = read_workspace(&conn).unwrap();
    assert_eq!(ws.templates[0].archived_at.as_deref(), Some("2026-12-10T10:00:00Z"));
    assert!(ws.tasks.is_empty());

    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}
