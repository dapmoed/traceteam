//! T12 — Jira link parsing, canonical URL building and duplicate warnings (no API requests).
use rusqlite::Connection;
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};
use traceteam_lib::commands::links::{
    duplicate_key_warning, format_issue_url, normalize_issue_key, normalize_jira_base, parse_issue_key,
    validate_open_url,
};
use traceteam_lib::db::migrate::{migrate_connection, MigrateOptions};
use traceteam_lib::db::transaction::{apply_changes, ApplyChangesInput, WriteDto};
use traceteam_lib::db::{open_connection, workspace::read_workspace};

static COUNTER: AtomicU64 = AtomicU64::new(0);

fn fresh(name: &str) -> (Connection, std::path::PathBuf) {
    let n = COUNTER.fetch_add(1, Ordering::SeqCst);
    let dir = std::env::temp_dir().join(format!("traceteam-links-{}-{}-{}", std::process::id(), n, name));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("workspace.db");
    let mut conn = open_connection(&path).unwrap();
    migrate_connection(&mut conn, Some(&path), &MigrateOptions::new("2026-12-09")).unwrap();
    (conn, path)
}

const BASE: &str = "https://jira.example.org/jira";

#[test]
fn t12_parse_and_format_issue_links() {
    // Bare key, case-insensitive, trimmed
    assert_eq!(normalize_issue_key("ABC-125").as_deref(), Some("ABC-125"));
    assert_eq!(normalize_issue_key("  abc-125 ").as_deref(), Some("ABC-125"));
    assert_eq!(parse_issue_key("ABC-125", BASE).as_deref(), Some("ABC-125"));
    assert_eq!(parse_issue_key("", BASE), None);
    assert_eq!(parse_issue_key("   ", BASE), None);
    assert_eq!(parse_issue_key("125", BASE), None);
    assert_eq!(parse_issue_key("ABC-", BASE), None);
    assert_eq!(parse_issue_key("ABC-12x", BASE), None);

    // Full link with deployment path and query/fragment tail
    assert_eq!(
        parse_issue_key("https://jira.example.org/jira/browse/ABC-125?focusedCommentId=501#comment-501", BASE).as_deref(),
        Some("ABC-125")
    );
    assert_eq!(parse_issue_key("https://jira.example.org/jira/browse/abc-7", BASE).as_deref(), Some("ABC-7"));

    // Another server, another protocol, another deployment path are rejected
    assert_eq!(parse_issue_key("https://other.example.org/jira/browse/ABC-125", BASE), None);
    assert_eq!(parse_issue_key("http://jira.example.org/jira/browse/ABC-125", BASE), None);
    assert_eq!(parse_issue_key("https://jira.example.org/browse/ABC-125", BASE), None);
    assert_eq!(parse_issue_key("https://jira.example.org/jira/browse/ABC-125/extra", BASE), None);
    assert_eq!(parse_issue_key("https://user:pass@jira.example.org/jira/browse/ABC-125", BASE), None);
    // No configured base: only bare keys are accepted
    assert_eq!(parse_issue_key("https://jira.example.org/jira/browse/ABC-125", ""), None);

    // Base URL validation preserves deployment path and rejects unsafe shapes
    assert_eq!(normalize_jira_base("https://jira.example.org/jira/").unwrap(), "https://jira.example.org/jira");
    assert_eq!(normalize_jira_base("  ").unwrap(), "");
    assert_eq!(normalize_jira_base("ftp://jira.example.org").unwrap_err().code, "INVALID_JIRA_BASE");
    assert_eq!(normalize_jira_base("https://user:pass@jira.example.org").unwrap_err().code, "INVALID_JIRA_BASE");
    assert_eq!(normalize_jira_base("https://jira.example.org/?a=1").unwrap_err().code, "INVALID_JIRA_BASE");

    // URL is rebuilt from base and key, never copied from an arbitrary string
    assert_eq!(
        format_issue_url("https://jira.example.org/jira/", "abc-125").unwrap(),
        "https://jira.example.org/jira/browse/ABC-125"
    );
    assert_eq!(format_issue_url("", "ABC-125").unwrap_err().code, "JIRA_NOT_CONFIGURED");
    assert_eq!(format_issue_url(BASE, "").unwrap_err().code, "INVALID_ISSUE_KEY");
    assert_eq!(format_issue_url(BASE, "not-a-key").unwrap_err().code, "INVALID_ISSUE_KEY");

    // Final gate before the system shell
    assert_eq!(
        validate_open_url("https://jira.example.org/jira/browse/ABC-125?x=1", BASE).unwrap(),
        "https://jira.example.org/jira/browse/ABC-125"
    );
    assert_eq!(validate_open_url("https://evil.example.org/jira/browse/ABC-125", BASE).unwrap_err().code, "INVALID_ISSUE_URL");
    assert_eq!(validate_open_url("javascript:alert(1)", BASE).unwrap_err().code, "INVALID_ISSUE_URL");
    assert_eq!(validate_open_url("file:///etc/passwd", BASE).unwrap_err().code, "INVALID_ISSUE_URL");
}

#[test]
fn t12_duplicate_key_warns_but_never_blocks_saving() {
    let (mut conn, path) = fresh("duplicates");
    let gen = read_workspace(&conn).unwrap().generation_id;
    let input = ApplyChangesInput {
        operation_id: "op-1".into(),
        generation_id: gen.clone(),
        expected_rev: 0,
        meeting_id: None,
        writes: vec![WriteDto {
            entity: "task".into(),
            op: "upsert".into(),
            id: "task-1".into(),
            data: Some(json!({
                "kind": "atomic",
                "parentId": null,
                "title": "Первая задача",
                "description": null,
                "jiraKey": "ABC-125",
                "position": 0,
                "createdAt": "2026-12-09T10:00:00Z",
                "trashGroupId": null
            })),
        }],
        changes: vec![],
        at: None,
        day: None,
    };
    apply_changes(&mut conn, &input).unwrap();
    let warning = duplicate_key_warning(&conn, "abc-125", Some("task-2")).unwrap();
    assert!(warning.is_some());
    assert!(warning.unwrap().contains("ABC-125"));
    // The task itself is excluded from the warning
    assert_eq!(duplicate_key_warning(&conn, "ABC-125", Some("task-1")).unwrap(), None);

    // Saving another task with the same key succeeds (warning is not a blocker)
    let input2 = ApplyChangesInput {
        operation_id: "op-2".into(),
        generation_id: gen,
        expected_rev: 1,
        meeting_id: None,
        writes: vec![WriteDto {
            entity: "task".into(),
            op: "upsert".into(),
            id: "task-2".into(),
            data: Some(json!({
                "kind": "atomic",
                "parentId": null,
                "title": "Вторая задача",
                "description": null,
                "jiraKey": "ABC-125",
                "position": 1,
                "createdAt": "2026-12-09T10:05:00Z",
                "trashGroupId": null
            })),
        }],
        changes: vec![],
        at: None,
        day: None,
    };
    apply_changes(&mut conn, &input2).unwrap();
    // Empty key never warns
    assert_eq!(duplicate_key_warning(&conn, "", None).unwrap(), None);

    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}
