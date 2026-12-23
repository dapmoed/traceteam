//! T14 — Agreed deadline renegotiation, closure snapshot, correction history and reopen.
use rusqlite::Connection;
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};
use traceteam_lib::db::migrate::{migrate_connection, MigrateOptions};
use traceteam_lib::db::transaction::{apply_changes, ApplyChangesInput, ChangeDto, WriteDto};
use traceteam_lib::db::{open_connection, workspace::read_workspace};

static COUNTER: AtomicU64 = AtomicU64::new(0);

fn fresh(name: &str) -> (Connection, std::path::PathBuf) {
    let n = COUNTER.fetch_add(1, Ordering::SeqCst);
    let dir = std::env::temp_dir().join(format!("traceteam-deadlines-{}-{}-{}", std::process::id(), n, name));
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

fn input(op_id: &str, rev: i64, generation: &str, writes: Vec<WriteDto>, changes: Vec<ChangeDto>, day: &str) -> ApplyChangesInput {
    ApplyChangesInput {
        operation_id: op_id.into(),
        generation_id: generation.into(),
        expected_rev: rev,
        meeting_id: None,
        writes,
        changes,
        at: Some("2026-12-09T10:00:00Z".into()),
        day: Some(day.into()),
    }
}

fn composite_task() -> WriteDto {
    w(
        "task",
        "upsert",
        "task-p",
        json!({"kind":"composite","parentId":null,"title":"Интеграция","description":null,"jiraKey":"TT-125","position":0,"createdAt":"2026-12-01T10:00:00Z","trashGroupId":null}),
    )
}

fn composite_row(initial: &str, deadline: &str, closed: Option<&str>, corrected: Option<&str>, at_close: Option<&str>) -> WriteDto {
    w(
        "composite",
        "upsert",
        "task-p",
        json!({
            "taskId":"task-p",
            "leadAnalystId":null,
            "initialDeadline":initial,
            "deadline":deadline,
            "closedOn":closed,
            "correctedClosedOn":corrected,
            "deadlineAtClose":at_close
        }),
    )
}

fn count_events(conn: &Connection, entity_id: &str, kind: &str, change_type: &str) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM events WHERE entity_id = ?1 AND entity_kind = ?2 AND type = ?3",
        rusqlite::params![entity_id, kind, change_type],
        |r| r.get(0),
    )
    .unwrap()
}

#[test]
fn t14_renegotiate_keeps_initial_and_writes_one_event_per_change() {
    let (mut conn, path) = fresh("renegotiate");
    let gen = read_workspace(&conn).unwrap().generation_id;
    apply_changes(
        &mut conn,
        &input("op-create", 0, &gen, vec![composite_task(), composite_row("2026-12-24", "2026-12-24", None, None, None)], vec![], "2026-12-09"),
    )
    .unwrap();

    // 24 → 28 without comment: current deadline and one history row + one event in one operation
    let first = vec![
        composite_row("2026-12-24", "2026-12-28", None, None, None),
        w(
            "deadline_change",
            "upsert",
            "dc-1",
            json!({"id":"dc-1","taskId":"task-p","oldDay":"2026-12-24","newDay":"2026-12-28","comment":null,"eventId":"evt-dc-1"}),
        ),
    ];
    let changes1 = vec![ChangeDto {
        entity_kind: "composite".into(),
        entity_id: "task-p".into(),
        change_type: "deadline_changed".into(),
        before: Some(json!({"deadline":"2026-12-24"})),
        after: Some(json!({"deadline":"2026-12-28"})),
        comment: None,
    }];
    apply_changes(&mut conn, &input("op-reneg-1", 1, &gen, first, changes1, "2026-12-10")).unwrap();
    let ws1 = read_workspace(&conn).unwrap();
    let comp1 = ws1.composites.iter().find(|c| c.task_id == "task-p").unwrap();
    assert_eq!(comp1.initial_deadline, "2026-12-24");
    assert_eq!(comp1.deadline, "2026-12-28");
    assert_eq!(ws1.deadline_changes.len(), 1);
    assert_eq!(ws1.deadline_changes[0]["oldDay"], "2026-12-24");
    assert_eq!(ws1.deadline_changes[0]["newDay"], "2026-12-28");
    assert!(ws1.deadline_changes[0]["comment"].is_null());
    assert_eq!(count_events(&conn, "task-p", "composite", "deadline_changed"), 1);
    let (day1, comment1): (String, Option<String>) = conn
        .query_row(
            "SELECT day, comment FROM events WHERE entity_id = 'task-p' AND type = 'deadline_changed'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(day1, "2026-12-10");
    assert_eq!(comment1, None);

    // 28 → 29 with comment
    let second = vec![
        composite_row("2026-12-24", "2026-12-29", None, None, None),
        w(
            "deadline_change",
            "upsert",
            "dc-2",
            json!({"id":"dc-2","taskId":"task-p","oldDay":"2026-12-28","newDay":"2026-12-29","comment":"Согласовано с заказчиком","eventId":"evt-dc-2"}),
        ),
    ];
    let changes2 = vec![ChangeDto {
        entity_kind: "composite".into(),
        entity_id: "task-p".into(),
        change_type: "deadline_changed".into(),
        before: Some(json!({"deadline":"2026-12-28"})),
        after: Some(json!({"deadline":"2026-12-29"})),
        comment: Some("Согласовано с заказчиком".into()),
    }];
    apply_changes(&mut conn, &input("op-reneg-2", 2, &gen, second, changes2, "2026-12-11")).unwrap();
    let ws2 = read_workspace(&conn).unwrap();
    let comp2 = ws2.composites.iter().find(|c| c.task_id == "task-p").unwrap();
    assert_eq!(comp2.initial_deadline, "2026-12-24");
    assert_eq!(comp2.deadline, "2026-12-29");
    assert_eq!(ws2.deadline_changes.len(), 2);
    assert_eq!(ws2.deadline_changes[1]["comment"], "Согласовано с заказчиком");
    assert_eq!(count_events(&conn, "task-p", "composite", "deadline_changed"), 2);
    let (_, comment2): (String, Option<String>) = conn
        .query_row(
            "SELECT day, comment FROM events WHERE entity_id = 'task-p' AND type = 'deadline_changed' AND comment IS NOT NULL",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(comment2.as_deref(), Some("Согласовано с заказчиком"));

    // Repeat 29 → 29 is rejected at persistence level and does not add a third event
    let repeat = vec![
        composite_row("2026-12-24", "2026-12-29", None, None, None),
        w(
            "deadline_change",
            "upsert",
            "dc-3",
            json!({"id":"dc-3","taskId":"task-p","oldDay":"2026-12-29","newDay":"2026-12-29","comment":null,"eventId":"evt-dc-3"}),
        ),
    ];
    let err = apply_changes(
        &mut conn,
        &input(
            "op-reneg-repeat",
            3,
            &gen,
            repeat,
            vec![ChangeDto {
                entity_kind: "composite".into(),
                entity_id: "task-p".into(),
                change_type: "deadline_changed".into(),
                before: Some(json!({"deadline":"2026-12-29"})),
                after: Some(json!({"deadline":"2026-12-29"})),
                comment: None,
            }],
            "2026-12-12",
        ),
    )
    .unwrap_err();
    assert_eq!(err.code, "NO_DEADLINE_CHANGE");
    // Duplicate 28 → 29 history row is rejected too
    let dup = vec![
        composite_row("2026-12-24", "2026-12-29", None, None, None),
        w(
            "deadline_change",
            "upsert",
            "dc-4",
            json!({"id":"dc-4","taskId":"task-p","oldDay":"2026-12-28","newDay":"2026-12-29","comment":null,"eventId":"evt-dc-4"}),
        ),
    ];
    let dup_err = apply_changes(&mut conn, &input("op-reneg-dup", 3, &gen, dup, vec![], "2026-12-12")).unwrap_err();
    assert_eq!(dup_err.code, "DUPLICATE_DEADLINE_CHANGE");
    // History row must match the current deadline
    let mismatch = vec![
        composite_row("2026-12-24", "2026-12-29", None, None, None),
        w(
            "deadline_change",
            "upsert",
            "dc-5",
            json!({"id":"dc-5","taskId":"task-p","oldDay":"2026-12-29","newDay":"2026-12-30","comment":null,"eventId":"evt-dc-5"}),
        ),
    ];
    let mismatch_err = apply_changes(&mut conn, &input("op-reneg-mismatch", 3, &gen, mismatch, vec![], "2026-12-12")).unwrap_err();
    assert_eq!(mismatch_err.code, "DEADLINE_MISMATCH");
    // Initial deadline is immutable
    let initial_err = apply_changes(
        &mut conn,
        &input("op-initial", 3, &gen, vec![composite_row("2026-12-25", "2026-12-29", None, None, None)], vec![], "2026-12-12"),
    )
    .unwrap_err();
    assert_eq!(initial_err.code, "INITIAL_DEADLINE_IMMUTABLE");
    assert_eq!(count_events(&conn, "task-p", "composite", "deadline_changed"), 2);
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

#[test]
fn t14_closing_composite_preserves_snapshot_and_corrections() {
    let (mut conn, path) = fresh("closure");
    let gen = read_workspace(&conn).unwrap().generation_id;
    apply_changes(
        &mut conn,
        &input(
            "op-create",
            0,
            &gen,
            vec![composite_task(), composite_row("2027-01-31", "2027-02-05", None, None, None)],
            vec![],
            "2027-01-29",
        ),
    )
    .unwrap();

    // Closing last work sets closedOn and the deadline snapshot, event stays in January
    let close_changes = vec![ChangeDto {
        entity_kind: "composite".into(),
        entity_id: "task-p".into(),
        change_type: "closed".into(),
        before: Some(json!({"closedOn": null})),
        after: Some(json!({"closedOn":"2027-01-31","deadlineAtClose":"2027-02-05"})),
        comment: None,
    }];
    apply_changes(
        &mut conn,
        &input(
            "op-close",
            1,
            &gen,
            vec![composite_row("2027-01-31", "2027-02-05", Some("2027-01-31"), None, Some("2027-02-05"))],
            close_changes,
            "2027-01-31",
        ),
    )
    .unwrap();
    let ws_closed = read_workspace(&conn).unwrap();
    let comp = ws_closed.composites.iter().find(|c| c.task_id == "task-p").unwrap();
    assert_eq!(comp.closed_on.as_deref(), Some("2027-01-31"));
    assert_eq!(comp.corrected_closed_on, None);
    assert_eq!(comp.deadline_at_close.as_deref(), Some("2027-02-05"));

    // Manual correction to 1 February keeps the original closedOn
    let corr_changes = vec![ChangeDto {
        entity_kind: "composite".into(),
        entity_id: "task-p".into(),
        change_type: "closed_on_corrected".into(),
        before: Some(json!({"closedOn":"2027-01-31","correctedClosedOn":null})),
        after: Some(json!({"closedOn":"2027-01-31","correctedClosedOn":"2027-02-01"})),
        comment: None,
    }];
    apply_changes(
        &mut conn,
        &input(
            "op-correct",
            2,
            &gen,
            vec![composite_row("2027-01-31", "2027-02-05", Some("2027-01-31"), Some("2027-02-01"), Some("2027-02-05"))],
            corr_changes,
            "2027-02-01",
        ),
    )
    .unwrap();
    let ws_corrected = read_workspace(&conn).unwrap();
    let comp2 = ws_corrected.composites.iter().find(|c| c.task_id == "task-p").unwrap();
    assert_eq!(comp2.closed_on.as_deref(), Some("2027-01-31"));
    assert_eq!(comp2.corrected_closed_on.as_deref(), Some("2027-02-01"));
    assert_eq!(comp2.deadline_at_close.as_deref(), Some("2027-02-05"));
    // Closure event remains in January, correction event is in February
    let close_day: String = conn
        .query_row("SELECT day FROM events WHERE entity_id = 'task-p' AND type = 'closed'", [], |r| r.get(0))
        .unwrap();
    let corr_day: String = conn
        .query_row("SELECT day FROM events WHERE entity_id = 'task-p' AND type = 'closed_on_corrected'", [], |r| r.get(0))
        .unwrap();
    assert_eq!(close_day, "2027-01-31");
    assert_eq!(corr_day, "2027-02-01");

    // Invalid states are rejected
    let closed_changed = apply_changes(
        &mut conn,
        &input(
            "op-change-closed",
            3,
            &gen,
            vec![composite_row("2027-01-31", "2027-02-05", Some("2027-02-02"), Some("2027-02-01"), Some("2027-02-05"))],
            vec![],
            "2027-02-02",
        ),
    )
    .unwrap_err();
    assert_eq!(closed_changed.code, "CLOSED_ON_IMMUTABLE");
    let snapshot_changed = apply_changes(
        &mut conn,
        &input(
            "op-change-snapshot",
            3,
            &gen,
            vec![composite_row("2027-01-31", "2027-02-05", Some("2027-01-31"), Some("2027-02-01"), Some("2027-02-06"))],
            vec![],
            "2027-02-02",
        ),
    )
    .unwrap_err();
    assert_eq!(snapshot_changed.code, "DEADLINE_AT_CLOSE_IMMUTABLE");
    let corrected_without_close = apply_changes(
        &mut conn,
        &input(
            "op-corr-open",
            3,
            &gen,
            vec![composite_row("2027-01-31", "2027-02-05", None, Some("2027-02-01"), None)],
            vec![],
            "2027-02-02",
        ),
    )
    .unwrap_err();
    assert_eq!(corrected_without_close.code, "VALIDATION_ERROR");
    let close_without_snapshot = apply_changes(
        &mut conn,
        &input(
            "op-close-no-snapshot",
            3,
            &gen,
            vec![composite_row("2027-01-31", "2027-02-05", Some("2027-01-31"), None, None)],
            vec![],
            "2027-02-02",
        ),
    )
    .unwrap_err();
    assert_eq!(close_without_snapshot.code, "VALIDATION_ERROR");

    // Reopen clears current close date and correction, keeping the earlier event with January date
    apply_changes(
        &mut conn,
        &input(
            "op-reopen",
            3,
            &gen,
            vec![composite_row("2027-01-31", "2027-02-05", None, None, None)],
            vec![ChangeDto {
                entity_kind: "composite".into(),
                entity_id: "task-p".into(),
                change_type: "reopened".into(),
                before: Some(json!({"closedOn":"2027-01-31","correctedClosedOn":"2027-02-01","deadlineAtClose":"2027-02-05"})),
                after: Some(json!({"closedOn":null,"correctedClosedOn":null,"deadlineAtClose":null})),
                comment: None,
            }],
            "2027-02-01",
        ),
    )
    .unwrap();
    let ws_reopened = read_workspace(&conn).unwrap();
    let comp3 = ws_reopened.composites.iter().find(|c| c.task_id == "task-p").unwrap();
    assert_eq!(comp3.closed_on, None);
    assert_eq!(comp3.corrected_closed_on, None);
    assert_eq!(comp3.deadline_at_close, None);
    assert_eq!(comp3.initial_deadline, "2027-01-31");
    assert_eq!(comp3.deadline, "2027-02-05");
    let close_day_after: String = conn
        .query_row("SELECT day FROM events WHERE entity_id = 'task-p' AND type = 'closed'", [], |r| r.get(0))
        .unwrap();
    assert_eq!(close_day_after, "2027-01-31");

    // Close again later: new date is used, history keeps both closures and one reopen
    apply_changes(
        &mut conn,
        &input(
            "op-reclose",
            4,
            &gen,
            vec![composite_row("2027-01-31", "2027-02-05", Some("2027-02-02"), None, Some("2027-02-05"))],
            vec![ChangeDto {
                entity_kind: "composite".into(),
                entity_id: "task-p".into(),
                change_type: "closed".into(),
                before: Some(json!({"closedOn": null})),
                after: Some(json!({"closedOn":"2027-02-02","deadlineAtClose":"2027-02-05"})),
                comment: None,
            }],
            "2027-02-02",
        ),
    )
    .unwrap();
    let ws_final = read_workspace(&conn).unwrap();
    let comp4 = ws_final.composites.iter().find(|c| c.task_id == "task-p").unwrap();
    assert_eq!(comp4.closed_on.as_deref(), Some("2027-02-02"));
    assert_eq!(comp4.deadline_at_close.as_deref(), Some("2027-02-05"));
    assert_eq!(count_events(&conn, "task-p", "composite", "closed"), 2);
    assert_eq!(count_events(&conn, "task-p", "composite", "reopened"), 1);
    assert_eq!(count_events(&conn, "task-p", "composite", "closed_on_corrected"), 1);
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}
