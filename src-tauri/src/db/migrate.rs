//! Ordered, non-destructive migrations with mandatory pre-migration backup (T07).
use rusqlite::{params, Connection, OptionalExtension};
use std::path::{Path, PathBuf};
use uuid::Uuid;

use super::backup::backup_before_migration;
use crate::util::is_date_only;

pub struct Migration {
    pub version: i64,
    pub name: &'static str,
    pub sql: &'static str,
}

pub const MIGRATIONS: &[Migration] = &[
    Migration { version: 1, name: "001_base", sql: include_str!("../../migrations/001_base.sql") },
    Migration { version: 2, name: "002_work", sql: include_str!("../../migrations/002_work.sql") },
    Migration { version: 3, name: "003_calendar", sql: include_str!("../../migrations/003_calendar.sql") },
    Migration { version: 4, name: "004_meetings", sql: include_str!("../../migrations/004_meetings.sql") },
    Migration { version: 5, name: "005_meeting_day", sql: include_str!("../../migrations/005_meeting_day.sql") },
];

pub fn latest_version() -> i64 {
    MIGRATIONS.iter().map(|m| m.version).max().unwrap_or(0)
}

#[derive(Debug, Clone)]
pub struct MigrateOptions {
    pub today: String,
    /// Test-only failure injection: abort pre-migration backup.
    pub fail_backup: bool,
    pub backup_dir: Option<PathBuf>,
}

impl MigrateOptions {
    pub fn new(today: &str) -> Self {
        Self { today: today.to_string(), fail_backup: false, backup_dir: None }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MigrationReport {
    pub initialized: bool,
    pub from_version: i64,
    pub to_version: i64,
    pub backup_path: Option<PathBuf>,
}

fn table_exists(conn: &Connection, name: &str) -> rusqlite::Result<bool> {
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
        params![name],
        |row| row.get(0),
    )?;
    Ok(count > 0)
}

pub fn current_schema_version(conn: &Connection) -> rusqlite::Result<i64> {
    if !table_exists(conn, "meta")? {
        return Ok(0);
    }
    let version: Option<i64> = conn
        .query_row("SELECT schema_version FROM meta WHERE id = 1", [], |row| row.get(0))
        .optional()?;
    Ok(version.unwrap_or(0))
}

fn seed_defaults(tx: &rusqlite::Transaction<'_>, today: &str) -> rusqlite::Result<()> {
    // Roles are seeded once per fresh database only.
    let roles = [
        ("11111111-1111-4111-8111-000000000001", "Тимлид", Some("#A78BFA")),
        ("11111111-1111-4111-8111-000000000002", "Аналитик", Some("#F59799")),
        ("11111111-1111-4111-8111-000000000003", "Разработчик", Some("#66C58B")),
        ("11111111-1111-4111-8111-000000000004", "QA", Some("#EDCA5A")),
    ];
    for (id, name, color) in roles {
        tx.execute(
            "INSERT OR IGNORE INTO roles(id, name, color, archived_at) VALUES (?1, ?2, ?3, NULL)",
            params![id, name, color],
        )?;
    }
    let work_types = [
        ("22222222-2222-4222-8222-000000000001", "Аналитика", "#F59799"),
        ("22222222-2222-4222-8222-000000000002", "Разработка", "#66C58B"),
        ("22222222-2222-4222-8222-000000000003", "Тестирование", "#EDCA5A"),
        ("22222222-2222-4222-8222-000000000004", "Ревью", "#356AB3"),
        ("22222222-2222-4222-8222-000000000005", "Прочее", "#98A6B6"),
    ];
    for (id, name, color) in work_types {
        tx.execute(
            "INSERT OR IGNORE INTO work_types(id, name, color, archived_at) VALUES (?1, ?2, ?3, NULL)",
            params![id, name, color],
        )?;
    }
    let absence_types = [
        ("33333333-3333-4333-8333-000000000001", "vacation", "Отпуск", 1),
        ("33333333-3333-4333-8333-000000000002", "sick_leave", "Больничный", 1),
        ("33333333-3333-4333-8333-000000000003", "day_off", "Отгул", 1),
        ("33333333-3333-4333-8333-000000000004", "trip", "Командировка", 1),
        ("33333333-3333-4333-8333-000000000005", "other", "Другое", 0),
    ];
    for (id, code, name, unavailable) in absence_types {
        tx.execute(
            "INSERT OR IGNORE INTO absence_types(id, code, name, unavailable, archived_at) VALUES (?1, ?2, ?3, ?4, NULL)",
            params![id, code, name, unavailable],
        )?;
    }
    // 8 hours per day Monday–Friday.
    for weekday in 0..7 {
        let minutes: i64 = if weekday < 5 { 480 } else { 0 };
        tx.execute(
            "INSERT OR IGNORE INTO calendar_weekly(weekday, minutes) VALUES (?1, ?2)",
            params![weekday, minutes],
        )?;
    }
    tx.execute(
        "INSERT OR IGNORE INTO workspace_settings(id, jira_base_url, trash_retention_days, standard_workday_minutes, hide_children_of_discussed)
         VALUES (1, '', 30, 480, 1)",
        [],
    )?;
    tx.execute(
        "INSERT OR IGNORE INTO meta(id, schema_version, dataset_id, generation_id, rev, as_of_day)
         VALUES (1, 0, ?1, ?2, 0, ?3)",
        params![Uuid::new_v4().to_string(), Uuid::new_v4().to_string(), today],
    )?;
    Ok(())
}

fn apply_migration(tx: &rusqlite::Transaction<'_>, m: &Migration) -> rusqlite::Result<()> {
    tx.execute_batch(m.sql)?;
    tx.execute("UPDATE meta SET schema_version = ?1 WHERE id = 1", params![m.version])?;
    Ok(())
}

/// The working day of the main machine. A change of the local day is a new
/// revision for the clients (C6); the old events keep their timestamps.
fn update_working_day(tx: &rusqlite::Transaction<'_>, today: &str) -> rusqlite::Result<()> {
    let current: Option<String> = tx
        .query_row("SELECT as_of_day FROM meta WHERE id = 1", [], |row| row.get(0))
        .optional()?;
    if current.as_deref() != Some(today) {
        tx.execute("UPDATE meta SET as_of_day = ?1, rev = rev + 1 WHERE id = 1", params![today])?;
    }
    Ok(())
}

/// Migrate a connection. A fresh database is initialized directly; an existing
/// older database is backed up and verified before any migration runs.
pub fn migrate_connection(
    conn: &mut Connection,
    db_path: Option<&Path>,
    options: &MigrateOptions,
) -> Result<MigrationReport, String> {
    if !is_date_only(&options.today) {
        return Err(format!("Некорректная рабочая дата: {}", options.today));
    }
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .map_err(|e| format!("Не удалось включить внешние ключи: {e}"))?;
    let initialized = table_exists(conn, "meta").map_err(|e| e.to_string())?
        && current_schema_version(conn).map_err(|e| e.to_string())? > 0;
    let from_version = if initialized { current_schema_version(conn).map_err(|e| e.to_string())? } else { 0 };
    let latest = latest_version();
    if initialized && from_version >= latest {
        // The scheme is current: only the working day of the main machine is
        // brought up to date (after sleep, at midnight or after a restart).
        let tx = conn.transaction().map_err(|e| format!("Не удалось начать транзакцию рабочего дня: {e}"))?;
        update_working_day(&tx, &options.today).map_err(|e| format!("Не удалось обновить рабочий день: {e}"))?;
        tx.commit().map_err(|e| format!("Не удалось зафиксировать рабочий день: {e}"))?;
        return Ok(MigrationReport { initialized: false, from_version, to_version: from_version, backup_path: None });
    }

    let mut backup_path = None;
    if initialized {
        let path = db_path.ok_or_else(|| "Для миграции существующей базы нужен путь к файлу".to_string())?;
        if options.fail_backup {
            return Err("Не удалось создать резервную копию перед миграцией: сбой записи (инъекция ошибки)".into());
        }
        let created = backup_before_migration(path, from_version, options.backup_dir.as_deref())
            .map_err(|e| format!("Резервная копия перед миграцией не создана: {e}"))?;
        backup_path = Some(created);
    }

    let tx = conn.transaction().map_err(|e| format!("Не удалось начать транзакцию миграции: {e}"))?;
    if !initialized {
        // Base tables must exist before default directories can be seeded.
        let base = MIGRATIONS.iter().find(|m| m.version == 1).ok_or_else(|| "Нет базовой миграции".to_string())?;
        apply_migration(&tx, base).map_err(|e| format!("Миграция {} не применена: {e}", base.name))?;
        seed_defaults(&tx, &options.today).map_err(|e| format!("Не удалось инициализировать базу: {e}"))?;
    }
    for m in MIGRATIONS.iter().filter(|m| m.version > from_version && (!(!initialized && m.version == 1))) {
        apply_migration(&tx, m).map_err(|e| format!("Миграция {} не применена: {e}", m.name))?;
    }
    update_working_day(&tx, &options.today).map_err(|e| format!("Не удалось обновить рабочий день: {e}"))?;
    tx.commit().map_err(|e| format!("Не удалось зафиксировать миграцию: {e}"))?;
    Ok(MigrationReport {
        initialized: !initialized,
        from_version,
        to_version: latest,
        backup_path,
    })
}

/// Backwards-compatible helper used by tests and callers that only need defaults.
pub fn migrate_new_database(conn: &mut Connection, today: &str) -> Result<MigrationReport, String> {
    migrate_connection(conn, None, &MigrateOptions::new(today))
}

/// Register a later migration without touching the source registry (used by tests to simulate old DB versions).
pub fn apply_single_migration_for_tests(conn: &Connection, version: i64) -> Result<(), String> {
    let m = MIGRATIONS.iter().find(|m| m.version == version).ok_or_else(|| "unknown migration".to_string())?;
    conn.execute_batch(m.sql).map_err(|e| e.to_string())
}
