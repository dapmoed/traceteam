//! E2 measurement helper (review #50): measures the SQLite read/apply path and
//! the backup on a temporary database seeded from a workspace JSON dump.
//! Not registered as an application command. It is a backend measurement, not
//! a native GUI scenario.
//!
//! Usage: e2_bench <workspace-json> <task-id> <edits:100>
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use traceteam_lib::db;
use traceteam_lib::db::backup::run_manual_backup;
use traceteam_lib::db::migrate::{migrate_connection, MigrateOptions};
use traceteam_lib::db::transaction::{apply_changes, ApplyChangesInput, ApplyChangesResult};
use traceteam_lib::db::workspace::read_workspace;

fn s(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_string()
}

fn opt_s(v: &Value) -> Option<String> {
    v.as_str().map(|x| x.to_string())
}

fn i(v: &Value) -> i64 {
    v.as_i64().unwrap_or(0)
}

fn insert_json_workspace(conn: &mut rusqlite::Connection, ws: &Value) -> Result<(), String> {
    let tx = conn.transaction().map_err(|e| format!("line {}: {e}", line!()))?;
    for role in ws["roles"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        tx.execute(
            "INSERT OR IGNORE INTO roles(id, name, color, archived_at) VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params![s(&role["id"]), s(&role["name"]), opt_s(&role["color"]), opt_s(&role["archivedAt"])],
        )
        .map_err(|e| format!("line {}: {e}", line!()))?;
    }
    for wt in ws["workTypes"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        tx.execute(
            "INSERT OR IGNORE INTO work_types(id, name, color, archived_at) VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params![s(&wt["id"]), s(&wt["name"]), s(&wt["color"]), opt_s(&wt["archivedAt"])],
        )
        .map_err(|e| format!("line {}: {e}", line!()))?;
    }
    // Seeded absence types have the same codes; the demo uses its own ids.
    tx.execute("DELETE FROM absence_types", []).map_err(|e| format!("line {}: {e}", line!()))?;
    for at in ws["absenceTypes"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        tx.execute(
            "INSERT INTO absence_types(id, code, name, unavailable, archived_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![s(&at["id"]), s(&at["code"]), s(&at["name"]), if at["unavailable"].as_bool().unwrap_or(false) { 1 } else { 0 }, opt_s(&at["archivedAt"])],
        )
        .map_err(|e| format!("line {}: {e}", line!()))?;
    }
    for emp in ws["employees"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        tx.execute(
            "INSERT OR IGNORE INTO employees(id, role_id, full_name, color, archived_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![s(&emp["id"]), s(&emp["roleId"]), s(&emp["fullName"]), s(&emp["color"]), opt_s(&emp["archivedAt"])],
        )
        .map_err(|e| format!("line {}: {e}", line!()))?;
    }
    // Parents must exist before children; the demo has one composite parent.
    let mut tasks: Vec<&Value> = ws["tasks"].as_array().map(|v| v.iter().collect()).unwrap_or_default();
    tasks.sort_by_key(|t| if s(&t["kind"]) == "composite" { 0 } else { 1 });
    for t in tasks {
        tx.execute(
            "INSERT INTO tasks(id, kind, parent_id, title, description, jira_key, position, created_at, trash_group_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            rusqlite::params![s(&t["id"]), s(&t["kind"]), opt_s(&t["parentId"]), s(&t["title"]), opt_s(&t["description"]), opt_s(&t["jiraKey"]), i(&t["position"]), s(&t["createdAt"]), opt_s(&t["trashGroupId"])],
        )
        .map_err(|e| format!("line {}: {e}", line!()))?;
    }
    for a in ws["atomics"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        let first_plan = a.get("firstPlan").filter(|v| !v.is_null()).map(|v| v.to_string());
        tx.execute(
            "INSERT INTO atomic_tasks(task_id, work_type_id, status, first_started_on, first_plan_json, latest_cycle_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            rusqlite::params![s(&a["taskId"]), opt_s(&a["workTypeId"]), s(&a["status"]), opt_s(&a["firstStartedOn"]), first_plan, opt_s(&a["latestCycleId"])],
        )
        .map_err(|e| format!("line {}: {e}", line!()))?;
    }
    for c in ws["composites"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        tx.execute(
            "INSERT INTO composites(task_id, lead_analyst_id, initial_deadline, deadline, closed_on, corrected_closed_on, deadline_at_close) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![s(&c["taskId"]), opt_s(&c["leadAnalystId"]), s(&c["initialDeadline"]), s(&c["deadline"]), opt_s(&c["closedOn"]), opt_s(&c["correctedClosedOn"]), opt_s(&c["deadlineAtClose"])],
        )
        .map_err(|e| format!("line {}: {e}", line!()))?;
    }
    for c in ws["cycles"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        let frozen = c.get("frozenAllocation").filter(|v| !v.is_null()).map(|v| v.to_string());
        tx.execute(
            "INSERT INTO cycles(id, task_id, sequence, employee_id, estimate_min, requested_days, opened_on, closed_on, frozen_allocation_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            rusqlite::params![s(&c["id"]), s(&c["taskId"]), i(&c["sequence"]), opt_s(&c["employeeId"]), c["estimateMin"].as_i64(), c["requestedDays"].as_i64(), s(&c["openedOn"]), opt_s(&c["closedOn"]), frozen],
        )
        .map_err(|e| format!("line {}: {e}", line!()))?;
        for p in c["periods"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
            tx.execute(
                "INSERT INTO periods(id, cycle_id, start, end, work_days, gap_before) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                rusqlite::params![s(&p["id"]), s(&c["id"]), s(&p["start"]), s(&p["end"]), i(&p["workDays"]), i(&p["gapBefore"])],
            )
            .map_err(|e| format!("line {}: {e}", line!()))?;
        }
    }
    for b in ws["baselinePeriods"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        tx.execute(
            "INSERT INTO baseline_periods(task_id, employee_id, start, end, work_days, gap_before) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            rusqlite::params![s(&b["taskId"]), s(&b["employeeId"]), s(&b["start"]), s(&b["end"]), i(&b["workDays"]), i(&b["gapBefore"])],
        )
        .map_err(|e| format!("line {}: {e}", line!()))?;
    }
    for f in ws["frozenDays"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        tx.execute(
            "INSERT OR REPLACE INTO frozen_days(cycle_id, day, employee_id, minutes, overflow_min, estimated_by_duration) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            rusqlite::params![s(&f["cycleId"]), s(&f["day"]), s(&f["employeeId"]), i(&f["minutes"]), i(&f["overflowMin"]), if f["estimatedByDuration"].as_bool().unwrap_or(false) { 1 } else { 0 }],
        )
        .map_err(|e| format!("line {}: {e}", line!()))?;
    }
    for d in ws["dependencies"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        tx.execute(
            "INSERT INTO dependencies(id, predecessor_id, successor_id) VALUES (?1, ?2, ?3)",
            rusqlite::params![s(&d["id"]), s(&d["predecessorId"]), s(&d["successorId"])],
        )
        .map_err(|e| format!("line {}: {e}", line!()))?;
    }
    for t in ws["templates"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        tx.execute(
            "INSERT INTO templates(id, name, description, archived_at) VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params![s(&t["id"]), s(&t["name"]), opt_s(&t["description"]), opt_s(&t["archivedAt"])],
        )
        .map_err(|e| format!("line {}: {e}", line!()))?;
    }
    for r in ws["templateRows"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        tx.execute(
            "INSERT INTO template_rows(id, template_id, position, title, work_type_id, duration_days, estimate_min) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![s(&r["id"]), s(&r["templateId"]), i(&r["position"]), s(&r["title"]), opt_s(&r["workTypeId"]), r["durationDays"].as_i64(), r["estimateMin"].as_i64()],
        )
        .map_err(|e| format!("line {}: {e}", line!()))?;
    }
    for e in ws["templateEdges"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        tx.execute(
            "INSERT INTO template_edges(template_id, predecessor_row_id, successor_row_id) VALUES (?1, ?2, ?3)",
            rusqlite::params![s(&e["templateId"]), s(&e["predecessorRowId"]), s(&e["successorRowId"])],
        )
        .map_err(|e| format!("line {}: {e}", line!()))?;
    }
    for ev in ws["events"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        let before = ev.get("before").filter(|v| !v.is_null()).map(|v| v.to_string());
        let after = ev.get("after").filter(|v| !v.is_null()).map(|v| v.to_string());
        tx.execute(
            "INSERT INTO events(id, operation_id, rev, ordinal, at, day, entity_kind, entity_id, type, before, after, meeting_id, comment) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            rusqlite::params![s(&ev["id"]), s(&ev["operationId"]), i(&ev["rev"]), i(&ev["ordinal"]), s(&ev["at"]), s(&ev["day"]), s(&ev["entityKind"]), s(&ev["entityId"]), s(&ev["type"]), before, after, opt_s(&ev["meetingId"]), opt_s(&ev["comment"])],
        )
        .map_err(|e| format!("line {}: {e}", line!()))?;
    }
    for n in ws["notes"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        tx.execute(
            "INSERT INTO notes(id, scope, subject_id, meeting_id, body, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![s(&n["id"]), s(&n["scope"]), s(&n["subjectId"]), opt_s(&n["meetingId"]), s(&n["body"]), s(&n["createdAt"]), s(&n["updatedAt"])],
        )
        .map_err(|e| format!("line {}: {e}", line!()))?;
    }
    for m in ws["meetings"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        tx.execute(
            "INSERT INTO meetings(id, started_at, ended_at, previous_end, stage, cursor_id, notes, final_snapshot_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            rusqlite::params![s(&m["id"]), s(&m["startedAt"]), opt_s(&m["endedAt"]), opt_s(&m["previousEnd"]), i(&m["stage"]), opt_s(&m["cursorId"]), opt_s(&m["notes"]), opt_s(&m["finalSnapshotJson"])],
        )
        .map_err(|e| format!("line {}: {e}", line!()))?;
    }
    for a in ws["absences"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        tx.execute(
            "INSERT INTO absences(id, employee_id, type_id, start, end, comment) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            rusqlite::params![s(&a["id"]), s(&a["employeeId"]), s(&a["typeId"]), s(&a["start"]), s(&a["end"]), opt_s(&a["comment"])],
        )
        .map_err(|e| format!("line {}: {e}", line!()))?;
    }
    tx.execute("UPDATE meta SET rev = ?1 WHERE id = 1", rusqlite::params![i(&ws["rev"])])
        .map_err(|e| format!("line {}: {e}", line!()))?;
    tx.commit().map_err(|e| e.to_string())
}

fn task_write(task: &Value, title: &str) -> Value {
    json!({
        "entity": "task",
        "op": "upsert",
        "id": s(&task["id"]),
        "data": {
            "kind": s(&task["kind"]),
            "parentId": task.get("parentId").cloned().unwrap_or(Value::Null),
            "title": title,
            "description": task.get("description").cloned().unwrap_or(Value::Null),
            "jiraKey": task.get("jiraKey").cloned().unwrap_or(Value::Null),
            "position": i(&task["position"]),
            "createdAt": s(&task["createdAt"]),
            "trashGroupId": task.get("trashGroupId").cloned().unwrap_or(Value::Null),
        }
    })
}

fn change_set(gen_id: &str, rev: i64, seq: usize, task: &Value, title: &str) -> Value {
    json!({
        "operationId": format!("e2-op-{seq}"),
        "generationId": gen_id,
        "expectedRev": rev,
        "meetingId": null,
        "writes": [task_write(task, title)],
        "changes": [{
            "entityKind": "task",
            "entityId": s(&task["id"]),
            "type": "updated",
            "before": { "title": s(&task["title"]) },
            "after": { "title": title },
            "comment": null,
        }],
        "at": "2026-12-09T10:00:00Z",
        "day": "2026-12-09",
    })
}

fn percentile(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let idx = (((p / 100.0) * sorted.len() as f64).ceil() as usize).saturating_sub(1).min(sorted.len() - 1);
    sorted[idx]
}

fn summary(mut ms: Vec<f64>) -> Value {
    ms.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let round = |v: f64| (v * 100.0).round() / 100.0;
    json!({
        "p50": round(percentile(&ms, 50.0)),
        "p95": round(percentile(&ms, 95.0)),
        "max": round(*ms.last().unwrap_or(&0.0)),
        "raw": ms.iter().map(|v| round(*v)).collect::<Vec<_>>(),
    })
}

static SQL_COUNT: AtomicUsize = AtomicUsize::new(0);

fn sql_trace(_sql: &str) {
    SQL_COUNT.fetch_add(1, Ordering::Relaxed);
}

fn elapsed_ms(start: Instant) -> f64 {
    start.elapsed().as_secs_f64() * 1000.0
}

/// Сверяет циклы и их периоды из read_workspace с прежним построчным чтением
/// periods WHERE cycle_id = ?1: тот же состав и порядок.
fn verify_cycles(conn: &rusqlite::Connection) -> Result<(usize, usize, bool), String> {
    let ws = read_workspace(conn).map_err(|e| e.message)?;
    let mut stmt = conn
        .prepare("SELECT id, task_id, sequence, employee_id, estimate_min, requested_days, opened_on, closed_on, frozen_allocation_json FROM cycles ORDER BY task_id, sequence")
        .map_err(|e| format!("line {}: {e}", line!()))?;
    type CycleRow = (String, String, i64, Option<String>, Option<i64>, Option<i64>, String, Option<String>, Option<String>);
    let rows: Vec<CycleRow> = stmt
        .query_map([], |r| {
            Ok((
                r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?,
            ))
        })
        .map_err(|e| format!("line {}: {e}", line!()))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("line {}: {e}", line!()))?;
    let mut period_stmt = conn
        .prepare("SELECT id, start, end, work_days, gap_before FROM periods WHERE cycle_id = ?1 ORDER BY start, end, id")
        .map_err(|e| format!("line {}: {e}", line!()))?;
    let mut expected = Vec::new();
    let mut periods_count = 0usize;
    for (id, task_id, sequence, employee_id, estimate_min, requested_days, opened_on, closed_on, frozen_text) in rows {
        let periods: Vec<Value> = period_stmt
            .query_map(rusqlite::params![id], |p| {
                Ok(json!({
                    "id": p.get::<_, String>(0)?,
                    "start": p.get::<_, String>(1)?,
                    "end": p.get::<_, String>(2)?,
                    "workDays": p.get::<_, i64>(3)?,
                    "gapBefore": p.get::<_, i64>(4)?,
                }))
            })
            .map_err(|e| format!("line {}: {e}", line!()))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("line {}: {e}", line!()))?;
        periods_count += periods.len();
        let frozen_allocation = match frozen_text {
            Some(t) => serde_json::from_str::<Vec<Value>>(&t).ok(),
            None => None,
        };
        expected.push(json!({
            "id": id,
            "taskId": task_id,
            "sequence": sequence,
            "employeeId": employee_id,
            "estimateMin": estimate_min,
            "requestedDays": requested_days,
            "periods": periods,
            "openedOn": opened_on,
            "closedOn": closed_on,
            "frozenAllocation": frozen_allocation,
        }));
    }
    let actual: Vec<Value> = serde_json::to_value(&ws.cycles).map_err(|e| e.to_string())?.as_array().cloned().unwrap_or_default();
    let cycles_count = actual.len();
    Ok((cycles_count, periods_count, actual == expected))
}

fn run_variant(ws_path: &Path, task_id: &str, edits: usize) -> Result<Value, String> {
    let text = std::fs::read_to_string(ws_path).map_err(|e| format!("line {}: {e}", line!()))?;
    let ws_json: Value = serde_json::from_str(&text).map_err(|e| format!("line {}: {e}", line!()))?;
    let db_path: PathBuf = std::env::temp_dir().join(format!(
        "traceteam-e2-{}-{}.db",
        std::process::id(),
        ws_path.file_stem().and_then(|x| x.to_str()).unwrap_or("ws")
    ));
    let _ = std::fs::remove_file(&db_path);
    let backup_dir = std::env::temp_dir().join(format!(
        "traceteam-e2-copies-{}-{}",
        std::process::id(),
        ws_path.file_stem().and_then(|x| x.to_str()).unwrap_or("ws")
    ));
    let _ = std::fs::remove_dir_all(&backup_dir);
    std::fs::create_dir_all(&backup_dir).map_err(|e| format!("line {}: {e}", line!()))?;

    let mut conn = db::open_connection(&db_path).map_err(|e| format!("open: {e}"))?;
    migrate_connection(&mut conn, Some(&db_path), &MigrateOptions::new("2026-12-09"))
        .map_err(|e| format!("migrate: {e}"))?;
    insert_json_workspace(&mut conn, &ws_json).map_err(|e| format!("seed: {e}"))?;

    let (cycles_checked, periods_checked, cycles_match) = verify_cycles(&conn)?;

    let task = ws_json["tasks"]
        .as_array()
        .and_then(|list| list.iter().find(|t| s(&t["id"]) == task_id))
        .ok_or_else(|| "task not found".to_string())?
        .clone();

    let gem: (String, String, i64) = conn
        .query_row("SELECT generation_id, dataset_id, rev FROM meta WHERE id = 1", [], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .map_err(|e| format!("line {}: {e}", line!()))?;
    let gen_id = gem.0;

    // Read latency and payload size.
    let mut read_ms = Vec::with_capacity(20);
    for _ in 0..20 {
        let start = Instant::now();
        let ws = read_workspace(&conn).map_err(|e| e.message)?;
        read_ms.push(elapsed_ms(start));
        let _ = ws;
    }
    let dto = read_workspace(&conn).map_err(|e| e.message)?;
    let workspace_dto_bytes = serde_json::to_string(&dto).map(|x| x.len()).unwrap_or(0);
    let workspace_json_bytes = text.len();

    // Число SQL-запросов одного полного чтения (трассировка включается только
    // на время подсчёта, чтобы не влиять на замеры времени).
    conn.trace(Some(sql_trace));
    SQL_COUNT.store(0, Ordering::Relaxed);
    let _ = read_workspace(&conn).map_err(|e| e.message)?;
    let read_sql = SQL_COUNT.load(Ordering::Relaxed);
    conn.trace(None);

    // 100 edits as the store does them: apply then full read.
    let mut apply_ms = Vec::with_capacity(edits);
    let mut total_ms = Vec::with_capacity(edits);
    let mut rev = gem.2;
    let mut apply_result_bytes = 0usize;
    for i in 0..edits {
        let set: ApplyChangesInput =
            serde_json::from_value(change_set(&gen_id, rev, i, &task, &format!("Заголовок правки {i}")))
                .map_err(|e| format!("line {}: {e}", line!()))?;
        let start = Instant::now();
        let res: ApplyChangesResult = apply_changes(&mut conn, &set).map_err(|e| format!("apply {:?}: {}", e.code, e.message))?;
        apply_ms.push(elapsed_ms(start));
        apply_result_bytes = serde_json::to_string(&res).map(|x| x.len()).unwrap_or(0);
        rev = res.rev;
        let start = Instant::now();
        let ws = read_workspace(&conn).map_err(|e| e.message)?;
        let _ = ws;
        total_ms.push(elapsed_ms(start) + apply_ms[apply_ms.len() - 1]);
    }

    // Число SQL-запросов одной правки и последующего чтения. Дополнительная
    // правка выполняется после основных замеров, чтобы не влиять на них.
    conn.trace(Some(sql_trace));
    SQL_COUNT.store(0, Ordering::Relaxed);
    let extra_set: ApplyChangesInput =
        serde_json::from_value(change_set(&gen_id, rev, edits * 3, &task, "Заголовок подсчёта"))
            .map_err(|e| format!("line {}: {e}", line!()))?;
    let extra_res = apply_changes(&mut conn, &extra_set).map_err(|e| format!("apply: {}", e.message))?;
    let apply_sql = SQL_COUNT.load(Ordering::Relaxed);
    rev = extra_res.rev;
    SQL_COUNT.store(0, Ordering::Relaxed);
    let _ = read_workspace(&conn).map_err(|e| e.message)?;
    let edit_read_sql = SQL_COUNT.load(Ordering::Relaxed);
    conn.trace(None);

    // Backup duration and 50 edits while a backup holds the shared connection
    // (the same mutex discipline as the desktop commands).
    let shared = Arc::new(Mutex::new(conn));
    let backup_start = Instant::now();
    {
        let guard = shared.lock().map_err(|_| "lock poisoned".to_string())?;
        run_manual_backup(&guard, &backup_dir, "2026-12-09-100000").map_err(|e| format!("backup: {}", e.0))?;
    }
    let backup_ms = elapsed_ms(backup_start);

    let mut with_backup_ms = Vec::with_capacity(edits);
    let backup_shared = Arc::clone(&shared);
    let backup_dir_clone = backup_dir.clone();
    let backup_thread = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(20));
        if let Ok(guard) = backup_shared.lock() {
            let _ = run_manual_backup(&guard, &backup_dir_clone, "2026-12-09-100001");
        }
    });
    for i in 0..edits {
        let start = Instant::now();
        let mut guard = shared.lock().map_err(|_| "lock poisoned".to_string())?;
        let set: ApplyChangesInput =
            serde_json::from_value(change_set(&gen_id, rev, edits + i, &task, &format!("Копия правки {i}")))
                .map_err(|e| format!("line {}: {e}", line!()))?;
        let res = apply_changes(&mut guard, &set).map_err(|e| e.message)?;
        rev = res.rev;
        let _ws = read_workspace(&guard).map_err(|e| e.message)?;
        drop(guard);
        with_backup_ms.push(elapsed_ms(start));
        std::thread::sleep(Duration::from_millis(1));
    }
    let _ = backup_thread.join();

    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_dir_all(&backup_dir);

    Ok(json!({
        "workspaceJsonBytes": workspace_json_bytes,
        "workspaceDtoBytes": workspace_dto_bytes,
        "applyResultBytes": apply_result_bytes,
        "readSql": read_sql,
        "applySql": apply_sql,
        "editReadSql": edit_read_sql,
        "cyclesChecked": cycles_checked,
        "periodsChecked": periods_checked,
        "cyclesMatch": cycles_match,
        "readMs": summary(read_ms),
        "applyMs": summary(apply_ms),
        "editToConfirmMs": summary(total_ms),
        "backupMs": (backup_ms * 100.0).round() / 100.0,
        "editsWithBackupMs": summary(with_backup_ms),
    }))
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 4 {
        eprintln!("usage: e2_bench <workspace-json> <task-id> <edits>");
        std::process::exit(2);
    }
    let edits: usize = args[3].parse().unwrap_or(100);
    // The mutex is shared by the commands in the application; the example
    // measures the same lock discipline serially and with a concurrent copy.
    match run_variant(Path::new(&args[1]), &args[2], edits) {
        Ok(value) => println!("E2_RUST {}", value),
        Err(e) => {
            eprintln!("e2_bench failed: {e}");
            std::process::exit(1);
        }
    }
}
