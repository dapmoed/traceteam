//! Directories, employees and archive rules (T09).
use rusqlite::{params, Connection, OptionalExtension};

use crate::commands::dto::{AbsenceTypeDto, EmployeeDto, RoleDto, WorkTypeDto};

pub fn list_employees(conn: &Connection, include_archived: bool) -> rusqlite::Result<Vec<EmployeeDto>> {
    let sql = if include_archived {
        "SELECT id, role_id, full_name, color, archived_at FROM employees ORDER BY full_name, id"
    } else {
        "SELECT id, role_id, full_name, color, archived_at FROM employees WHERE archived_at IS NULL ORDER BY full_name, id"
    };
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map([], |r| {
        Ok(EmployeeDto {
            id: r.get(0)?,
            role_id: r.get(1)?,
            full_name: r.get(2)?,
            color: r.get(3)?,
            archived_at: r.get(4)?,
        })
    })?;
    rows.collect()
}

/// C2 assignablePeople: excludes archived employees.
pub fn assignable_employees(conn: &Connection) -> rusqlite::Result<Vec<EmployeeDto>> {
    list_employees(conn, false)
}

pub fn list_roles(conn: &Connection) -> rusqlite::Result<Vec<RoleDto>> {
    let mut stmt = conn.prepare("SELECT id, name, color, archived_at FROM roles ORDER BY rowid")?;
    let rows = stmt.query_map([], |r| Ok(RoleDto { id: r.get(0)?, name: r.get(1)?, color: r.get(2)?, archived_at: r.get(3)? }))?;
    rows.collect()
}

pub fn list_work_types(conn: &Connection) -> rusqlite::Result<Vec<WorkTypeDto>> {
    let mut stmt = conn.prepare("SELECT id, name, color, archived_at FROM work_types ORDER BY rowid")?;
    let rows = stmt.query_map([], |r| Ok(WorkTypeDto { id: r.get(0)?, name: r.get(1)?, color: r.get(2)?, archived_at: r.get(3)? }))?;
    rows.collect()
}

pub fn list_absence_types(conn: &Connection) -> rusqlite::Result<Vec<AbsenceTypeDto>> {
    let mut stmt = conn.prepare("SELECT id, code, name, unavailable, archived_at FROM absence_types ORDER BY rowid")?;
    let rows = stmt.query_map([], |r| {
        Ok(AbsenceTypeDto {
            id: r.get(0)?,
            code: r.get(1)?,
            name: r.get(2)?,
            unavailable: r.get::<_, i64>(3)? != 0,
            archived_at: r.get(4)?,
        })
    })?;
    rows.collect()
}

pub fn can_assign_employee(conn: &Connection, employee_id: &str) -> rusqlite::Result<bool> {
    let archived: Option<Option<String>> = conn
        .query_row("SELECT archived_at FROM employees WHERE id = ?1", params![employee_id], |r| r.get(0))
        .optional()?;
    Ok(matches!(archived, Some(None)))
}

pub fn insert_employee(conn: &Connection, emp: &EmployeeDto) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO employees(id, role_id, full_name, color, archived_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![emp.id, emp.role_id, emp.full_name, emp.color, emp.archived_at],
    )?;
    Ok(())
}

pub fn archive_employee(conn: &Connection, id: &str, archived_at: &str) -> rusqlite::Result<usize> {
    conn.execute("UPDATE employees SET archived_at = ?1 WHERE id = ?2", params![archived_at, id])
}

/// Renaming a role never changes its immutable ID.
pub fn rename_role(conn: &Connection, id: &str, name: &str) -> rusqlite::Result<usize> {
    conn.execute("UPDATE roles SET name = ?1 WHERE id = ?2", params![name, id])
}

/// Previous assignment of an archived employee remains readable.
pub fn previous_assignments(conn: &Connection, employee_id: &str) -> rusqlite::Result<Vec<(String, String)>> {
    let mut stmt = conn.prepare("SELECT id, task_id FROM cycles WHERE employee_id = ?1 ORDER BY opened_on, id")?;
    let rows = stmt.query_map(params![employee_id], |r| Ok((r.get(0)?, r.get(1)?)))?;
    rows.collect()
}
