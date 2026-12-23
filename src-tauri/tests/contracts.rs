use traceteam_lib::commands::dto::WorkspaceDto;

fn fixture() -> serde_json::Value {
    let raw = include_str!("../../tests/fixtures/contracts/workspace.json");
    serde_json::from_str(raw).expect("fixture is valid JSON")
}

#[test]
fn t02_workspace_fixture_matches_rust_dto() {
    let value = fixture();
    let ws: WorkspaceDto = serde_json::from_value(value).expect("fixture deserializes into WorkspaceDto");
    ws.validate().expect("fixture is valid");
    assert_eq!(ws.employees.len(), 10);
    assert_eq!(ws.active_atomic_count(), 100);
    let roles: Vec<&str> = ws.roles.iter().map(|r| r.name.as_str()).collect();
    assert_eq!(roles, vec!["Тимлид", "Аналитик", "Разработчик", "QA"]);
    let tt127 = ws.tasks.iter().find(|t| t.jira_key.as_deref() == Some("TT-127")).expect("TT-127 exists");
    let parent = ws.tasks.iter().find(|t| t.id == tt127.parent_id.clone().unwrap()).expect("parent exists");
    assert_eq!(parent.jira_key.as_deref(), Some("TT-125"));
    let cycle = ws.cycles.iter().find(|c| c.task_id == tt127.id).unwrap();
    let siderov = ws.employees.iter().find(|e| e.id == cycle.employee_id.clone().unwrap()).unwrap();
    assert_eq!(siderov.full_name, "Сидоров Алексей");
}

#[test]
fn t02_unknown_version_is_rejected() {
    let mut value = fixture();
    value["schemaVersion"] = serde_json::json!(2);
    let ws: WorkspaceDto = serde_json::from_value(value).expect("structure parses");
    let err = ws.validate().expect_err("unknown version rejected");
    assert_eq!(err.code, "UNSUPPORTED_VERSION");
}

#[test]
fn t02_unknown_top_level_field_is_rejected() {
    let mut value = fixture();
    value["unexpectedField"] = serde_json::json!(true);
    let res: Result<WorkspaceDto, _> = serde_json::from_value(value);
    assert!(res.is_err(), "strict workspace parsing rejects unknown field");
}
