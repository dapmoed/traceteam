//! Transport DTO mirroring `src/application/contracts.ts` (camelCase JSON, C2).
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppErrorDto {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
    pub retryable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeriodDto {
    pub id: String,
    pub start: String,
    pub end: String,
    pub work_days: i64,
    pub gap_before: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AllocationDto {
    pub day: String,
    pub minutes: i64,
    pub task_id: String,
    pub cycle_id: String,
    pub employee_id: String,
    pub estimated_by_duration: bool,
    pub overflow_min: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskDto {
    pub id: String,
    pub kind: String,
    pub parent_id: Option<String>,
    pub title: String,
    pub description: Option<String>,
    pub jira_key: Option<String>,
    pub position: i64,
    pub created_at: String,
    pub trash_group_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AtomicDto {
    pub task_id: String,
    pub work_type_id: Option<String>,
    pub status: String,
    pub first_started_on: Option<String>,
    pub first_plan: Option<Vec<PeriodDto>>,
    pub latest_cycle_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CycleDto {
    pub id: String,
    pub task_id: String,
    pub sequence: i64,
    pub employee_id: Option<String>,
    pub estimate_min: Option<i64>,
    pub requested_days: Option<i64>,
    pub periods: Vec<PeriodDto>,
    pub opened_on: String,
    pub closed_on: Option<String>,
    pub frozen_allocation: Option<Vec<AllocationDto>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompositeDto {
    pub task_id: String,
    pub lead_analyst_id: Option<String>,
    pub initial_deadline: String,
    pub deadline: String,
    pub closed_on: Option<String>,
    pub corrected_closed_on: Option<String>,
    pub deadline_at_close: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BaselinePeriodDto {
    pub task_id: String,
    pub employee_id: String,
    pub start: String,
    pub end: String,
    pub work_days: i64,
    pub gap_before: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleDto {
    pub id: String,
    pub name: String,
    pub color: Option<String>,
    pub archived_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmployeeDto {
    pub id: String,
    pub role_id: String,
    pub full_name: String,
    pub color: String,
    pub archived_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkTypeDto {
    pub id: String,
    pub name: String,
    pub color: String,
    pub archived_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AbsenceTypeDto {
    pub id: String,
    pub code: String,
    pub name: String,
    pub unavailable: bool,
    pub archived_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AbsenceDto {
    pub id: String,
    pub employee_id: String,
    pub type_id: String,
    pub start: String,
    pub end: String,
    pub comment: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedDayDto {
    pub day: String,
    pub kind: String,
    pub minutes: i64,
    pub label: Option<String>,
    pub year: i64,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DayOverrideDto {
    pub day: String,
    pub kind: String,
    pub minutes: i64,
    pub label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkCalendarDto {
    pub weekly_minutes: Vec<i64>,
    pub imports: BTreeMap<String, ImportedDayDto>,
    pub overrides: BTreeMap<String, DayOverrideDto>,
    pub absences: Vec<AbsenceDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSettingsDto {
    pub jira_base_url: String,
    pub trash_retention_days: i64,
    pub standard_workday_minutes: i64,
    pub hide_children_of_discussed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DependencyDto {
    pub id: String,
    pub predecessor_id: String,
    pub successor_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateDto {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub archived_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateRowDto {
    pub id: String,
    pub template_id: String,
    pub position: i64,
    pub title: String,
    pub work_type_id: Option<String>,
    pub duration_days: Option<i64>,
    pub estimate_min: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateEdgeDto {
    pub template_id: String,
    pub predecessor_row_id: String,
    pub successor_row_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteDto {
    pub id: String,
    pub scope: String,
    pub subject_id: String,
    pub meeting_id: Option<String>,
    pub body: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkspaceDto {
    pub schema_version: i64,
    pub dataset_id: String,
    pub generation_id: String,
    pub rev: i64,
    pub as_of_day: String,
    pub calendar: WorkCalendarDto,
    pub settings: WorkspaceSettingsDto,
    pub roles: Vec<RoleDto>,
    pub employees: Vec<EmployeeDto>,
    pub work_types: Vec<WorkTypeDto>,
    pub absence_types: Vec<AbsenceTypeDto>,
    pub tasks: Vec<TaskDto>,
    pub atomics: Vec<AtomicDto>,
    pub composites: Vec<CompositeDto>,
    pub cycles: Vec<CycleDto>,
    pub baseline_periods: Vec<BaselinePeriodDto>,
    pub frozen_days: Vec<serde_json::Value>,
    pub dependencies: Vec<DependencyDto>,
    pub templates: Vec<TemplateDto>,
    pub template_rows: Vec<TemplateRowDto>,
    pub template_edges: Vec<TemplateEdgeDto>,
    pub events: Vec<serde_json::Value>,
    pub notes: Vec<NoteDto>,
    pub meetings: Vec<serde_json::Value>,
    pub agenda_items: Vec<serde_json::Value>,
    pub deadline_changes: Vec<serde_json::Value>,
    pub trash_groups: Vec<serde_json::Value>,
    pub calendar_imports: Vec<serde_json::Value>,
    pub absences: Vec<AbsenceDto>,
    pub schedule_conflicts: Vec<serde_json::Value>,
}

impl WorkspaceDto {
    pub fn validate(&self) -> Result<(), AppErrorDto> {
        if self.schema_version != 1 {
            return Err(AppErrorDto {
                code: "UNSUPPORTED_VERSION".into(),
                message: format!("Неизвестная версия формата: {}", self.schema_version),
                field: Some("schemaVersion".into()),
                retryable: false,
            });
        }
        if self.employees.is_empty() {
            return Err(AppErrorDto {
                code: "INVALID_WORKSPACE".into(),
                message: "Список сотрудников пуст".into(),
                field: Some("employees".into()),
                retryable: false,
            });
        }
        if self.calendar.weekly_minutes.len() != 7 {
            return Err(AppErrorDto {
                code: "INVALID_WORKSPACE".into(),
                message: "Рабочая неделя должна содержать 7 дней".into(),
                field: Some("calendar.weeklyMinutes".into()),
                retryable: false,
            });
        }
        Ok(())
    }

    pub fn active_atomic_count(&self) -> usize {
        self.atomics
            .iter()
            .filter(|a| a.status != "closed")
            .filter(|a| {
                self.tasks
                    .iter()
                    .any(|t| t.id == a.task_id && t.trash_group_id.is_none())
            })
            .count()
    }
}
