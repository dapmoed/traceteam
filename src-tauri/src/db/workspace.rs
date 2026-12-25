//! Build the full WorkspaceDto from SQLite in one consistent read (C4).
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::collections::BTreeMap;

use crate::commands::dto::*;

fn parse_json_opt(text: Option<String>) -> Option<Value> {
    text.and_then(|s| serde_json::from_str(&s).ok())
}

fn parse_json_value(text: String, fallback: Value) -> Value {
    serde_json::from_str(&text).unwrap_or(fallback)
}

pub fn read_workspace(conn: &Connection) -> Result<WorkspaceDto, AppErrorDto> {
    let map_err = |e: rusqlite::Error| AppErrorDto {
        code: "READ_FAILED".into(),
        message: format!("Не удалось прочитать данные: {e}"),
        field: None,
        retryable: false,
    };
    let (dataset_id, generation_id, rev, as_of_day): (String, String, i64, String) = conn
        .query_row("SELECT dataset_id, generation_id, rev, as_of_day FROM meta WHERE id = 1", [], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })
        .map_err(map_err)?;
    let (jira_base_url, trash_retention_days, standard_workday_minutes, hide_children): (String, i64, i64, i64) = conn
        .query_row(
            "SELECT jira_base_url, trash_retention_days, standard_workday_minutes, hide_children_of_discussed FROM workspace_settings WHERE id = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .map_err(map_err)?;

    let mut weekly_minutes = vec![0i64; 7];
    {
        let mut stmt = conn.prepare("SELECT weekday, minutes FROM calendar_weekly").map_err(map_err)?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))).map_err(map_err)?;
        for row in rows {
            let (w, m) = row.map_err(map_err)?;
            if (0..7).contains(&w) {
                weekly_minutes[w as usize] = m;
            }
        }
    }

    let mut imports: BTreeMap<String, ImportedDayDto> = BTreeMap::new();
    let mut overrides: BTreeMap<String, DayOverrideDto> = BTreeMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT day, layer, kind, minutes, label, year, source, import_day FROM calendar_days")
            .map_err(map_err)?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, Option<i64>>(5)?,
                    r.get::<_, Option<String>>(6)?,
                    r.get::<_, Option<String>>(7)?,
                ))
            })
            .map_err(map_err)?;
        for row in rows {
            let (day, layer, kind, minutes, label, year, source, import_day) = row.map_err(map_err)?;
            if layer == "import" {
                let y = year.unwrap_or_else(|| day.get(0..4).and_then(|s| s.parse().ok()).unwrap_or(0));
                imports.insert(
                    day.clone(),
                    ImportedDayDto {
                        day: import_day.unwrap_or_else(|| day.clone()),
                        kind,
                        minutes,
                        label,
                        year: y,
                        source: source.unwrap_or_else(|| "xmlcalendar".into()),
                    },
                );
            } else if layer == "override" {
                overrides.insert(day.clone(), DayOverrideDto { day, kind, minutes, label });
            }
        }
    }

    let mut stmt = conn.prepare("SELECT id, employee_id, type_id, start, end, comment FROM absences ORDER BY start, id").map_err(map_err)?;
    let absences: Vec<AbsenceDto> = stmt
        .query_map([], |r| {
            Ok(AbsenceDto {
                id: r.get(0)?,
                employee_id: r.get(1)?,
                type_id: r.get(2)?,
                start: r.get(3)?,
                end: r.get(4)?,
                comment: r.get(5)?,
            })
        })
        .map_err(map_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(map_err)?;

    let calendar = WorkCalendarDto {
        weekly_minutes,
        imports: imports.into_iter().collect(),
        overrides: overrides.into_iter().collect(),
        absences: absences.clone(),
    };

    let roles: Vec<RoleDto> = conn
        .prepare("SELECT id, name, color, archived_at FROM roles ORDER BY rowid")
        .map_err(map_err)?
        .query_map([], |r| Ok(RoleDto { id: r.get(0)?, name: r.get(1)?, color: r.get(2)?, archived_at: r.get(3)? }))
        .map_err(map_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(map_err)?;
    let employees: Vec<EmployeeDto> = conn
        .prepare("SELECT id, role_id, full_name, color, archived_at FROM employees ORDER BY rowid")
        .map_err(map_err)?
        .query_map([], |r| Ok(EmployeeDto { id: r.get(0)?, role_id: r.get(1)?, full_name: r.get(2)?, color: r.get(3)?, archived_at: r.get(4)? }))
        .map_err(map_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(map_err)?;
    let work_types: Vec<WorkTypeDto> = conn
        .prepare("SELECT id, name, color, archived_at FROM work_types ORDER BY rowid")
        .map_err(map_err)?
        .query_map([], |r| Ok(WorkTypeDto { id: r.get(0)?, name: r.get(1)?, color: r.get(2)?, archived_at: r.get(3)? }))
        .map_err(map_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(map_err)?;
    let absence_types: Vec<AbsenceTypeDto> = conn
        .prepare("SELECT id, code, name, unavailable, archived_at FROM absence_types ORDER BY rowid")
        .map_err(map_err)?
        .query_map([], |r| {
            Ok(AbsenceTypeDto { id: r.get(0)?, code: r.get(1)?, name: r.get(2)?, unavailable: r.get::<_, i64>(3)? != 0, archived_at: r.get(4)? })
        })
        .map_err(map_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(map_err)?;

    let tasks: Vec<TaskDto> = conn
        .prepare("SELECT id, kind, parent_id, title, description, jira_key, position, created_at, trash_group_id FROM tasks ORDER BY position, rowid")
        .map_err(map_err)?
        .query_map([], |r| {
            Ok(TaskDto {
                id: r.get(0)?,
                kind: r.get(1)?,
                parent_id: r.get(2)?,
                title: r.get(3)?,
                description: r.get(4)?,
                jira_key: r.get(5)?,
                position: r.get(6)?,
                created_at: r.get(7)?,
                trash_group_id: r.get(8)?,
            })
        })
        .map_err(map_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(map_err)?;

    let atomics: Vec<AtomicDto> = conn
        .prepare("SELECT task_id, work_type_id, status, first_started_on, first_plan_json, latest_cycle_id FROM atomic_tasks")
        .map_err(map_err)?
        .query_map([], |r| {
            let plan_text: Option<String> = r.get(4)?;
            let first_plan = match plan_text {
                Some(t) => serde_json::from_str::<Vec<PeriodDto>>(&t).ok(),
                None => None,
            };
            Ok(AtomicDto {
                task_id: r.get(0)?,
                work_type_id: r.get(1)?,
                status: r.get(2)?,
                first_started_on: r.get(3)?,
                first_plan,
                latest_cycle_id: r.get(5)?,
            })
        })
        .map_err(map_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(map_err)?;

    let composites: Vec<CompositeDto> = conn
        .prepare("SELECT task_id, lead_analyst_id, initial_deadline, deadline, closed_on, corrected_closed_on, deadline_at_close FROM composites")
        .map_err(map_err)?
        .query_map([], |r| {
            Ok(CompositeDto {
                task_id: r.get(0)?,
                lead_analyst_id: r.get(1)?,
                initial_deadline: r.get(2)?,
                deadline: r.get(3)?,
                closed_on: r.get(4)?,
                corrected_closed_on: r.get(5)?,
                deadline_at_close: r.get(6)?,
            })
        })
        .map_err(map_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(map_err)?;

    // Периоды всех циклов читаются одним запросом и группируются по cycle_id
    // (review R26): один и тот же порядок внутри цикла, без N+1.
    let mut periods_by_cycle: BTreeMap<String, Vec<PeriodDto>> = BTreeMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT cycle_id, id, start, end, work_days, gap_before FROM periods ORDER BY cycle_id, start, end, id")
            .map_err(map_err)?;
        let rows = stmt
            .query_map([], |p| {
                Ok((
                    p.get::<_, String>(0)?,
                    PeriodDto { id: p.get(1)?, start: p.get(2)?, end: p.get(3)?, work_days: p.get(4)?, gap_before: p.get(5)? },
                ))
            })
            .map_err(map_err)?;
        for row in rows {
            let (cycle_id, period) = row.map_err(map_err)?;
            periods_by_cycle.entry(cycle_id).or_default().push(period);
        }
    }

    let mut cycles: Vec<CycleDto> = Vec::new();
    {
        let mut stmt = conn
            .prepare("SELECT id, task_id, sequence, employee_id, estimate_min, requested_days, opened_on, closed_on, frozen_allocation_json FROM cycles ORDER BY task_id, sequence")
            .map_err(map_err)?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, Option<i64>>(4)?,
                    r.get::<_, Option<i64>>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, Option<String>>(7)?,
                    r.get::<_, Option<String>>(8)?,
                ))
            })
            .map_err(map_err)?;
        for row in rows {
            let (id, task_id, sequence, employee_id, estimate_min, requested_days, opened_on, closed_on, frozen_text) = row.map_err(map_err)?;
            let periods = periods_by_cycle.remove(&id).unwrap_or_default();
            let frozen_allocation = match frozen_text {
                Some(t) => serde_json::from_str::<Vec<AllocationDto>>(&t).ok(),
                None => None,
            };
            cycles.push(CycleDto { id, task_id, sequence, employee_id, estimate_min, requested_days, periods, opened_on, closed_on, frozen_allocation });
        }
    }

    let baseline_periods: Vec<BaselinePeriodDto> = conn
        .prepare("SELECT task_id, employee_id, start, end, work_days, gap_before FROM baseline_periods ORDER BY id")
        .map_err(map_err)?
        .query_map([], |r| {
            Ok(BaselinePeriodDto { task_id: r.get(0)?, employee_id: r.get(1)?, start: r.get(2)?, end: r.get(3)?, work_days: r.get(4)?, gap_before: r.get(5)? })
        })
        .map_err(map_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(map_err)?;

    let frozen_days: Vec<Value> = conn
        .prepare("SELECT cycle_id, day, employee_id, minutes, overflow_min, estimated_by_duration FROM frozen_days")
        .map_err(map_err)?
        .query_map([], |r| {
            Ok(json!({
                "cycleId": r.get::<_, String>(0)?,
                "day": r.get::<_, String>(1)?,
                "employeeId": r.get::<_, String>(2)?,
                "minutes": r.get::<_, i64>(3)?,
                "overflowMin": r.get::<_, i64>(4)?,
                "estimatedByDuration": r.get::<_, i64>(5)? != 0
            }))
        })
        .map_err(map_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(map_err)?;

    let dependencies: Vec<DependencyDto> = conn
        .prepare("SELECT id, predecessor_id, successor_id FROM dependencies")
        .map_err(map_err)?
        .query_map([], |r| Ok(DependencyDto { id: r.get(0)?, predecessor_id: r.get(1)?, successor_id: r.get(2)? }))
        .map_err(map_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(map_err)?;

    let templates: Vec<TemplateDto> = conn
        .prepare("SELECT id, name, description, archived_at FROM templates")
        .map_err(map_err)?
        .query_map([], |r| Ok(TemplateDto { id: r.get(0)?, name: r.get(1)?, description: r.get(2)?, archived_at: r.get(3)? }))
        .map_err(map_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(map_err)?;
    let template_rows: Vec<TemplateRowDto> = conn
        .prepare("SELECT id, template_id, position, title, work_type_id, duration_days, estimate_min FROM template_rows ORDER BY template_id, position")
        .map_err(map_err)?
        .query_map([], |r| {
            Ok(TemplateRowDto {
                id: r.get(0)?,
                template_id: r.get(1)?,
                position: r.get(2)?,
                title: r.get(3)?,
                work_type_id: r.get(4)?,
                duration_days: r.get(5)?,
                estimate_min: r.get(6)?,
            })
        })
        .map_err(map_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(map_err)?;
    let template_edges: Vec<TemplateEdgeDto> = conn
        .prepare("SELECT template_id, predecessor_row_id, successor_row_id FROM template_edges")
        .map_err(map_err)?
        .query_map([], |r| Ok(TemplateEdgeDto { template_id: r.get(0)?, predecessor_row_id: r.get(1)?, successor_row_id: r.get(2)? }))
        .map_err(map_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(map_err)?;

    let events: Vec<Value> = conn
        .prepare("SELECT id, operation_id, rev, ordinal, at, day, entity_kind, entity_id, type, before, after, meeting_id, comment FROM events ORDER BY rev, ordinal")
        .map_err(map_err)?
        .query_map([], |r| {
            let before: Option<String> = r.get(9)?;
            let after: Option<String> = r.get(10)?;
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "operationId": r.get::<_, String>(1)?,
                "rev": r.get::<_, i64>(2)?,
                "ordinal": r.get::<_, i64>(3)?,
                "at": r.get::<_, String>(4)?,
                "day": r.get::<_, String>(5)?,
                "entityKind": r.get::<_, String>(6)?,
                "entityId": r.get::<_, String>(7)?,
                "type": r.get::<_, String>(8)?,
                "before": parse_json_opt(before),
                "after": parse_json_opt(after),
                "meetingId": r.get::<_, Option<String>>(11)?,
                "comment": r.get::<_, Option<String>>(12)?,
            }))
        })
        .map_err(map_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(map_err)?;

    let notes: Vec<NoteDto> = conn
        .prepare("SELECT id, scope, subject_id, meeting_id, body, created_at, updated_at FROM notes")
        .map_err(map_err)?
        .query_map([], |r| {
            Ok(NoteDto {
                id: r.get(0)?,
                scope: r.get(1)?,
                subject_id: r.get(2)?,
                meeting_id: r.get(3)?,
                body: r.get(4)?,
                created_at: r.get(5)?,
                updated_at: r.get(6)?,
            })
        })
        .map_err(map_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(map_err)?;

    let meetings: Vec<Value> = conn
        .prepare("SELECT id, started_at, ended_at, previous_end, stage, cursor_id, notes, final_snapshot_json, meeting_day FROM meetings")
        .map_err(map_err)?
        .query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "startedAt": r.get::<_, String>(1)?,
                "endedAt": r.get::<_, Option<String>>(2)?,
                "previousEnd": r.get::<_, Option<String>>(3)?,
                "stage": r.get::<_, i64>(4)?,
                "cursorId": r.get::<_, Option<String>>(5)?,
                "notes": r.get::<_, Option<String>>(6)?,
                "finalSnapshotJson": r.get::<_, Option<String>>(7)?,
                "date": r.get::<_, Option<String>>(8)?,
            }))
        })
        .map_err(map_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(map_err)?;

    let agenda_items: Vec<Value> = conn
        .prepare("SELECT meeting_id, stage, subject_kind, subject_id, position, discussed_at, skipped_reason FROM agenda_items ORDER BY meeting_id, stage, position")
        .map_err(map_err)?
        .query_map([], |r| {
            Ok(json!({
                "meetingId": r.get::<_, String>(0)?,
                "stage": r.get::<_, i64>(1)?,
                "subjectKind": r.get::<_, String>(2)?,
                "subjectId": r.get::<_, String>(3)?,
                "position": r.get::<_, i64>(4)?,
                "discussedAt": r.get::<_, Option<String>>(5)?,
                "skippedReason": r.get::<_, Option<String>>(6)?,
            }))
        })
        .map_err(map_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(map_err)?;

    let deadline_changes: Vec<Value> = conn
        .prepare("SELECT id, task_id, old_day, new_day, comment, event_id FROM deadline_changes")
        .map_err(map_err)?
        .query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "taskId": r.get::<_, String>(1)?,
                "oldDay": r.get::<_, String>(2)?,
                "newDay": r.get::<_, String>(3)?,
                "comment": r.get::<_, Option<String>>(4)?,
                "eventId": r.get::<_, String>(5)?,
            }))
        })
        .map_err(map_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(map_err)?;

    let trash_groups: Vec<Value> = conn
        .prepare("SELECT id, removed_at, root_id FROM trash_groups")
        .map_err(map_err)?
        .query_map([], |r| Ok(json!({ "id": r.get::<_, String>(0)?, "removedAt": r.get::<_, String>(1)?, "rootId": r.get::<_, String>(2)? })))
        .map_err(map_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(map_err)?;

    let calendar_imports: Vec<Value> = conn
        .prepare("SELECT id, year, country, source, imported_at FROM calendar_imports")
        .map_err(map_err)?
        .query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "year": r.get::<_, i64>(1)?,
                "country": r.get::<_, String>(2)?,
                "source": r.get::<_, String>(3)?,
                "importedAt": r.get::<_, String>(4)?,
            }))
        })
        .map_err(map_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(map_err)?;

    let schedule_conflicts: Vec<Value> = conn
        .prepare("SELECT id, cycle_id, day, reason, previous_minutes, resolved_at FROM schedule_conflicts")
        .map_err(map_err)?
        .query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "cycleId": r.get::<_, String>(1)?,
                "day": r.get::<_, String>(2)?,
                "reason": r.get::<_, String>(3)?,
                "previousMinutes": r.get::<_, Option<i64>>(4)?,
                "resolvedAt": r.get::<_, Option<String>>(5)?,
            }))
        })
        .map_err(map_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(map_err)?;

    Ok(WorkspaceDto {
        schema_version: 1,
        dataset_id,
        generation_id,
        rev,
        as_of_day,
        calendar,
        settings: WorkspaceSettingsDto {
            jira_base_url,
            trash_retention_days,
            standard_workday_minutes,
            hide_children_of_discussed: hide_children != 0,
        },
        roles,
        employees,
        work_types,
        absence_types,
        tasks,
        atomics,
        composites,
        cycles,
        baseline_periods,
        frozen_days,
        dependencies,
        templates,
        template_rows,
        template_edges,
        events,
        notes,
        meetings,
        agenda_items,
        deadline_changes,
        trash_groups,
        calendar_imports,
        absences,
        schedule_conflicts,
    })
}

/// Brings the working day of the database up to the local day of the main
/// machine. Called before commands and reads; a change of the day is a new
/// revision for the clients of C6. Old events are not touched.
pub fn sync_as_of_day(conn: &Connection, today: &str) -> Result<bool, AppErrorDto> {
    if !crate::util::is_date_only(today) {
        return Err(AppErrorDto {
            code: "INVALID_DAY".into(),
            message: format!("Некорректная рабочая дата: {today}"),
            field: None,
            retryable: false,
        });
    }
    let changed = conn
        .execute(
            "UPDATE meta SET as_of_day = ?1, rev = rev + 1 WHERE id = 1 AND as_of_day <> ?1",
            params![today],
        )
        .map_err(|e| AppErrorDto {
            code: "DB_ERROR".into(),
            message: format!("Не удалось обновить рабочий день: {e}"),
            field: None,
            retryable: false,
        })?;
    Ok(changed > 0)
}

pub fn meta_rev(conn: &Connection) -> rusqlite::Result<i64> {
    conn.query_row("SELECT rev FROM meta WHERE id = 1", [], |r| r.get(0))
}

pub fn generation_id(conn: &Connection) -> rusqlite::Result<String> {
    conn.query_row("SELECT generation_id FROM meta WHERE id = 1", [], |r| r.get(0))
}

/// The version of the work set without reading its data: the data set, the
/// generation, the revision and the working day (review #51).
pub fn meta_version(conn: &Connection) -> rusqlite::Result<(String, String, i64, String)> {
    conn.query_row(
        "SELECT dataset_id, generation_id, rev, as_of_day FROM meta WHERE id = 1",
        [],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )
}

#[allow(dead_code)]
pub fn parse_events_like(text: &str) -> Value {
    parse_json_value(text.to_string(), Value::Null)
}
