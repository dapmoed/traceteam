//! T34 — copies of the database and the restore.
//!
//! The checks are made on the real files of the database: the copy is opened
//! apart and read, the restore replaces the file of the database and the old
//! WAL/SHM files do not stay next to the new one.
use std::path::{Path, PathBuf};

use rusqlite::Connection;

use traceteam_lib::commands::maintenance::{default_backup_dir, resolve_backup_folder};
use traceteam_lib::db::configure;
use traceteam_lib::db::backup::{
    classify, is_plain_sqlite_file, list_backups, missed_backup_pending, rotate_daily_copies,
    run_daily_backup, run_manual_backup, verify_database_file, BackupKind,
};
use traceteam_lib::db::migrate::{migrate_connection, MigrateOptions};
use traceteam_lib::db::restore::{
    read_identity, restore_database, restore_database_with_day, verify_restore_source,
};
use traceteam_lib::db::migrate::{apply_single_migration_for_tests, latest_version};

const ROLE_ID: &str = "11111111-1111-4111-8111-000000000003";

/// A fresh database with the schema and one employee.
fn make_database(path: &Path) -> Connection {
    let mut conn = Connection::open(path).unwrap();
    let options = MigrateOptions::new("2026-12-07");
    migrate_connection(&mut conn, Some(path), &options).unwrap();
    conn.execute(
        "INSERT INTO employees(id, role_id, full_name, color, archived_at) VALUES (?1, ?2, ?3, ?4, NULL)",
        rusqlite::params!["emp-1", ROLE_ID, "Сидоров Алексей", "#66C58B"],
    )
    .unwrap();
    conn
}

fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("traceteam-backup-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// The number of the employees of the database file.
fn employee_count(path: &Path) -> i64 {
    let conn = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    conn.query_row("SELECT COUNT(*) FROM employees", [], |row| row.get(0)).unwrap()
}

#[test]
fn t34_the_daily_copy_is_verified_and_published() {
    let dir = temp_dir("daily");
    let db_path = dir.join("traceteam.db");
    let conn = make_database(&db_path);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();

    let entry = run_daily_backup(&conn, &copies, 30, "2026-12-07").unwrap();
    assert_eq!(entry.name, "traceteam-2026-12-07.db");
    assert!(entry.path.is_file());
    assert!(entry.size > 0);
    // The copy is a full database: it is read apart and it has the data.
    verify_database_file(&entry.path).unwrap();
    assert_eq!(employee_count(&entry.path), 1);
    // The copy of the application is not encrypted.
    assert!(is_plain_sqlite_file(&entry.path));
    // The temporary file of the publication is gone.
    let names: Vec<String> = std::fs::read_dir(&copies)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().to_string())
        .collect();
    assert_eq!(names, vec!["traceteam-2026-12-07.db".to_string()]);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t34_the_rotation_removes_only_the_old_daily_copies() {
    let dir = temp_dir("rotate");
    let db_path = dir.join("traceteam.db");
    let conn = make_database(&db_path);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();

    for day in ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"] {
        run_daily_backup(&conn, &copies, 30, day).unwrap();
    }
    run_manual_backup(&conn, &copies, "2026-12-07T10-30-00").unwrap();
    run_manual_backup(&conn, &copies, "2026-12-07T11-00-00").unwrap();

    let removed = rotate_daily_copies(&copies, 2).unwrap();
    assert_eq!(removed, 2);

    let entries = list_backups(&copies);
    let daily: Vec<&str> = entries
        .iter()
        .filter(|entry| entry.kind == BackupKind::Daily)
        .map(|entry| entry.name.as_str())
        .collect();
    let manual: Vec<&str> = entries
        .iter()
        .filter(|entry| entry.kind == BackupKind::Manual)
        .map(|entry| entry.name.as_str())
        .collect();
    assert_eq!(daily, vec!["traceteam-2026-12-03.db", "traceteam-2026-12-04.db"]);
    // The manual copies are never removed by the rotation.
    assert_eq!(manual.len(), 2);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t34_the_missed_copy_of_the_day_is_reported() {
    let dir = temp_dir("missed");
    let db_path = dir.join("traceteam.db");
    let conn = make_database(&db_path);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();

    assert!(missed_backup_pending(&copies, "2026-12-07"));
    run_daily_backup(&conn, &copies, 30, "2026-12-07").unwrap();
    assert!(!missed_backup_pending(&copies, "2026-12-07"));
    // The copy of another day does not close the gap of the current day.
    assert!(missed_backup_pending(&copies, "2026-12-08"));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t34_the_kind_of_the_copy_is_read_from_its_name() {
    assert_eq!(classify("traceteam-2026-12-07.db"), Some(BackupKind::Daily));
    assert_eq!(classify("traceteam-manual-2026-12-07T10-30-00.db"), Some(BackupKind::Manual));
    assert_eq!(classify("traceteam.pre-migration-v3.bak.db"), Some(BackupKind::PreMigration));
    assert_eq!(classify("traceteam-safety-traceteam.db"), Some(BackupKind::Safety));
    assert_eq!(classify("readme.txt"), None);
}

#[test]
fn t34_the_restore_replaces_the_database_and_changes_the_generation() {
    let dir = temp_dir("restore");
    let db_path = dir.join("traceteam.db");
    let conn = make_database(&db_path);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();

    let source = run_daily_backup(&conn, &copies, 30, "2026-12-07").unwrap().path;
    let identity = read_identity(&conn).unwrap();
    assert!(!identity.generation_id.is_empty());

    // The database is changed after the copy.
    conn.execute("UPDATE employees SET full_name = ?1 WHERE id = ?2", rusqlite::params!["Иванов Илья", "emp-1"]).unwrap();
    conn.execute("DELETE FROM employees WHERE id = ?1", rusqlite::params!["emp-1"]).unwrap();
    conn.execute(
        "INSERT INTO employees(id, role_id, full_name, color, archived_at) VALUES (?1, ?2, ?3, ?4, NULL)",
        rusqlite::params!["emp-2", ROLE_ID, "Петров Пётр", "#EDCA5A"],
    )
    .unwrap();
    drop(conn);
    assert_eq!(employee_count(&db_path), 1);

    let outcome = restore_database(&db_path, &source, &copies, &identity).unwrap();
    // The safety copy of the database before the restore is kept.
    assert!(outcome.safety_copy.is_file());
    // The data of the copy is back.
    assert_eq!(employee_count(&db_path), 1);
    let restored = Connection::open(&db_path).unwrap();
    let name: String = restored
        .query_row("SELECT full_name FROM employees WHERE id = ?1", rusqlite::params!["emp-1"], |row| row.get(0))
        .unwrap();
    assert_eq!(name, "Сидоров Алексей");
    // The generation changes after the restore (§6), the settings survive it.
    let generation: String = restored
        .query_row("SELECT generation_id FROM meta WHERE id = 1", [], |row| row.get(0))
        .unwrap();
    assert_ne!(generation, identity.generation_id);
    assert_eq!(generation, outcome.generation_id);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t34_the_restore_leaves_no_old_wal_files_next_to_the_database() {
    let dir = temp_dir("wal");
    let db_path = dir.join("traceteam.db");
    let conn = make_database(&db_path);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();
    let source = run_daily_backup(&conn, &copies, 30, "2026-12-07").unwrap().path;
    let identity = read_identity(&conn).unwrap();
    drop(conn);

    // The sidecar files of the WAL are created next to the database.
    std::fs::write(dir.join("traceteam.db-wal"), b"wal").unwrap();
    std::fs::write(dir.join("traceteam.db-shm"), b"shm").unwrap();

    restore_database(&db_path, &source, &copies, &identity).unwrap();
    assert!(!dir.join("traceteam.db-wal").exists());
    assert!(!dir.join("traceteam.db-shm").exists());
    // The temporary file of the restore is gone as well.
    assert!(!dir.join(".traceteam.restore").exists());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t34_the_restore_of_a_broken_copy_is_refused_and_the_database_stays() {
    let dir = temp_dir("broken");
    let db_path = dir.join("traceteam.db");
    let conn = make_database(&db_path);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();
    let identity = read_identity(&conn).unwrap();
    drop(conn);

    let broken = copies.join("traceteam-manual-broken.db");
    std::fs::write(&broken, b"this is not a database").unwrap();

    let error = restore_database(&db_path, &broken, &copies, &identity).unwrap_err();
    assert!(error.0.contains("Копия повреждена"), "unexpected message: {}", error.0);
    // The database of the user is untouched.
    assert_eq!(employee_count(&db_path), 1);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t34_the_copy_of_a_newer_schema_is_refused() {
    let dir = temp_dir("newer");
    let db_path = dir.join("traceteam.db");
    let conn = make_database(&db_path);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();
    let source = run_daily_backup(&conn, &copies, 30, "2026-12-07").unwrap().path;
    drop(conn);

    // The copy claims a schema of a newer version.
    let newer = Connection::open(&source).unwrap();
    newer.execute("UPDATE meta SET schema_version = schema_version + 100 WHERE id = 1", []).unwrap();
    drop(newer);

    let error = verify_restore_source(&source).unwrap_err();
    assert!(error.0.contains("более новой версией"));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t34_an_unavailable_folder_of_the_copies_is_reported() {
    let dir = temp_dir("unavailable");
    let db_path = dir.join("traceteam.db");
    let conn = make_database(&db_path);
    let missing = dir.join("no-such-folder");

    let error = run_daily_backup(&conn, &missing, 30, "2026-12-07").unwrap_err();
    assert!(error.0.contains("Папка резервных копий недоступна"));
    let error = run_manual_backup(&conn, &missing, "2026-12-07T10-30-00").unwrap_err();
    assert!(error.0.contains("Папка резервных копий недоступна"));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t34_a_failure_keeps_every_copy_and_the_next_one_leaves_thirty() {
    let dir = temp_dir("thirty");
    let db_path = dir.join("traceteam.db");
    let conn = make_database(&db_path);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();

    // Thirty daily copies and one manual copy.
    for index in 0..30 {
        let day = format!("2026-11-{:02}", index + 1);
        run_daily_backup(&conn, &copies, 30, &day).unwrap();
    }
    run_manual_backup(&conn, &copies, "2026-12-07T10-30-00").unwrap();
    assert_eq!(list_backups(&copies).len(), 31);

    // A failure of the copy removes nothing.
    let error = run_daily_backup(&conn, &dir.join("no-such-folder"), 30, "2026-12-07").unwrap_err();
    assert!(error.0.contains("Папка резервных копий недоступна"));
    assert_eq!(list_backups(&copies).len(), 31);

    // The successful copy leaves thirty daily copies and the manual one.
    run_daily_backup(&conn, &copies, 30, "2026-12-07").unwrap();
    let entries = list_backups(&copies);
    let daily = entries.iter().filter(|entry| entry.kind == BackupKind::Daily).count();
    let manual = entries.iter().filter(|entry| entry.kind == BackupKind::Manual).count();
    assert_eq!(daily, 30);
    assert_eq!(manual, 1);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t34_the_history_of_the_tasks_survives_the_restore() {
    let dir = temp_dir("history");
    let db_path = dir.join("traceteam.db");
    let conn = make_database(&db_path);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();

    // The task and its history are written before the copy.
    conn.execute(
        "INSERT INTO events(id, operation_id, rev, ordinal, at, day, entity_kind, entity_id, type, before, after, meeting_id, comment)
         VALUES ('ev-1', 'op-1', 1, 0, '2026-12-07T09:00:00Z', '2026-12-07', 'task', 'emp-1', 'created', NULL, '{}', NULL, NULL)",
        [],
    )
    .unwrap();
    let source = run_daily_backup(&conn, &copies, 30, "2026-12-07").unwrap().path;
    let identity = read_identity(&conn).unwrap();
    drop(conn);

    restore_database(&db_path, &source, &copies, &identity).unwrap();
    let restored = Connection::open(&db_path).unwrap();
    let count: i64 = restored
        .query_row("SELECT COUNT(*) FROM events WHERE entity_id = ?1", rusqlite::params!["emp-1"], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 1);
    let kind: String = restored
        .query_row("SELECT type FROM events WHERE id = 'ev-1'", [], |row| row.get(0))
        .unwrap();
    assert_eq!(kind, "created");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t34_a_copy_is_made_into_a_chosen_folder_whatever_its_kind() {
    let dir = temp_dir("network");
    let db_path = dir.join("traceteam.db");
    let conn = make_database(&db_path);
    // A folder with the name of a shared disk: the code of the copy does not
    // depend on the kind of the path. The colon of the Windows name is left
    // out: it is not allowed in a name of a folder on Windows.
    let shared = dir.join("Общая папка (S)");
    std::fs::create_dir_all(&shared).unwrap();

    let entry = run_daily_backup(&conn, &shared, 30, "2026-12-07").unwrap();
    assert!(entry.path.starts_with(&shared));
    assert!(entry.path.is_file());
    verify_database_file(&entry.path).unwrap();

    let _ = std::fs::remove_dir_all(&dir);
}


// ---------- A1 (review #01, #07, #09): restore, unique safety copy, old schema ----------

/// A real database file with `count` employees (the first one is emp-1).
fn make_database_with_employees(path: &Path, count: usize) -> Connection {
    let conn = make_database(path);
    for index in 1..count {
        conn.execute(
            "INSERT INTO employees(id, role_id, full_name, color, archived_at) VALUES (?1, ?2, ?3, ?4, NULL)",
            rusqlite::params![format!("emp-{}", index + 1), ROLE_ID, format!("Сотрудник {}", index + 1), "#66C58B"],
        )
        .unwrap();
    }
    conn
}

fn sha_of(path: &Path) -> String {
    use sha2::{Digest, Sha256};
    let bytes = std::fs::read(path).unwrap();
    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    hex::encode(hasher.finalize())
}

#[test]
fn t34_review_a1_restore_safety_copy_roundtrip_4_to_0_to_4() {
    let dir = temp_dir("a1-roundtrip");
    let db_path = dir.join("traceteam.db");
    let conn = make_database_with_employees(&db_path, 4);
    assert_eq!(employee_count(&db_path), 4);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();

    // An empty database (zero employees) is the copy the user restores first.
    let empty_path = dir.join("empty.db");
    let empty = make_database(&empty_path);
    empty.execute("DELETE FROM employees", []).unwrap();
    assert_eq!(employee_count(&empty_path), 0);

    let identity = read_identity(&conn).unwrap();
    drop(empty);
    drop(conn);

    let first = restore_database(&db_path, &empty_path, &copies, &identity).unwrap();
    assert_eq!(employee_count(&db_path), 0, "после восстановления пустой копии задач 0");
    assert!(first.safety_copy.is_file());

    // The safety copy made by the first restore still holds the original 4 records.
    assert_eq!(employee_count(&first.safety_copy), 4);
    let safety_checksum = sha_of(&first.safety_copy);

    let live = Connection::open(&db_path).unwrap();
    let identity_after_first = read_identity(&live).unwrap();
    drop(live);
    let second = restore_database(&db_path, &first.safety_copy, &copies, &identity_after_first).unwrap();
    assert_eq!(employee_count(&db_path), 4, "восстановление страховочной копии возвращает 4 записи");
    assert_ne!(first.safety_copy, second.safety_copy, "страховочные копии получают уникальные имена");
    // The source file chosen by the user stayed byte-for-byte unchanged.
    assert_eq!(sha_of(&first.safety_copy), safety_checksum);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t34_review_a1_missing_source_is_refused_before_safety_copy() {
    let dir = temp_dir("a1-missing");
    let db_path = dir.join("traceteam.db");
    let conn = make_database_with_employees(&db_path, 4);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();
    let identity = read_identity(&conn).unwrap();
    drop(conn);

    // The copy was chosen by the user and then removed before confirmation.
    let source = copies.join("traceteam-2026-12-07.db");
    let before = list_backups(&copies).len();
    let error = restore_database(&db_path, &source, &copies, &identity).unwrap_err();
    assert!(error.0.contains("не найден"), "unexpected message: {}", error.0);
    assert_eq!(employee_count(&db_path), 4);
    // No new safety copy was created for the failed restore.
    assert_eq!(list_backups(&copies).len(), before);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t34_review_a1_write_error_keeps_the_previous_copy() {
    let dir = temp_dir("a1-write-error");
    let db_path = dir.join("traceteam.db");
    let conn = make_database(&db_path);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();
    let dest = copies.join("traceteam-2026-12-07.db");
    std::fs::write(&dest, b"OLD COPY").unwrap();
    // A directory at the temporary path makes publication fail before replacing dest.
    std::fs::create_dir_all(copies.join(".traceteam-2026-12-07.db.tmp")).unwrap();

    let error = run_daily_backup(&conn, &copies, 30, "2026-12-07").unwrap_err();
    assert!(!error.0.is_empty());
    assert_eq!(std::fs::read(&dest).unwrap(), b"OLD COPY");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t34_review_a3_restore_sets_the_current_local_day() {
    let dir = temp_dir("a3-restore-day");
    let db_path = dir.join("traceteam.db");
    let conn = make_database(&db_path);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();
    // The copy stores the working day of the day it was made (2026-12-07).
    let source = run_daily_backup(&conn, &copies, 30, "2026-12-07").unwrap().path;
    let identity = read_identity(&conn).unwrap();
    assert_eq!(identity.as_of_day, "2026-12-07");
    drop(conn);

    // The restore happens on another local day: the restored database gets
    // the current day, not the old day of the copy (review #03).
    let outcome = restore_database_with_day(
        &db_path,
        &source,
        &copies,
        &identity,
        Some("2026-01-13"),
    )
    .unwrap();
    assert_ne!(outcome.generation_id, identity.generation_id);
    let restored = Connection::open(&db_path).unwrap();
    let (day, generation): (String, String) = restored
        .query_row("SELECT as_of_day, generation_id FROM meta WHERE id = 1", [], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .unwrap();
    assert_eq!(day, "2026-01-13");
    assert_eq!(generation, outcome.generation_id);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t34_review_a3_restore_of_an_old_schema_copy_migrates_with_the_current_day() {
    let dir = temp_dir("a3-restore-old-day");
    let db_path = dir.join("traceteam.db");
    let live = make_database(&db_path);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();
    let identity = read_identity(&live).unwrap();
    drop(live);

    let old_path = copies.join("traceteam-2026-11-01.db");
    let old = Connection::open(&old_path).unwrap();
    apply_single_migration_for_tests(&old, 1).unwrap();
    old.execute(
        "INSERT INTO meta(id, schema_version, dataset_id, generation_id, rev, as_of_day) VALUES (1, 1, 'ds-old', 'gen-old', 0, '2026-11-01')",
        [],
    )
    .unwrap();
    old.execute(
        "INSERT INTO workspace_settings(id, jira_base_url, trash_retention_days, standard_workday_minutes, hide_children_of_discussed) VALUES (1, '', 30, 480, 1)",
        [],
    )
    .unwrap();
    drop(old);

    restore_database_with_day(&db_path, &old_path, &copies, &identity, Some("2026-01-13")).unwrap();
    let restored = Connection::open(&db_path).unwrap();
    let (version, day): (i64, String) = restored
        .query_row("SELECT schema_version, as_of_day FROM meta WHERE id = 1", [], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .unwrap();
    assert_eq!(version, latest_version());
    assert_eq!(day, "2026-01-13");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t03_review_the_default_backup_folder_is_created_and_a_chosen_missing_one_is_reported() {
    let dir = temp_dir("a3-default-folder");
    let data = dir.join("data");
    std::fs::create_dir_all(&data).unwrap();
    let db_path = data.join("traceteam.db");
    let conn = make_database(&db_path);
    assert!(!default_backup_dir(&db_path).exists());

    // The default folder of the copies is the only one that is created.
    let default = resolve_backup_folder(&db_path, None).unwrap();
    assert_eq!(default, default_backup_dir(&db_path));
    assert!(default.is_dir());
    let entry = run_daily_backup(&conn, &default, 30, "2026-12-07").unwrap();
    assert!(entry.path.is_file());

    // An explicit folder that disappeared is reported and never created.
    let missing = dir.join("no-such-folder");
    let error = resolve_backup_folder(&db_path, Some(missing.to_string_lossy().to_string())).unwrap_err();
    assert_eq!(error.code, "BACKUP_FOLDER_UNAVAILABLE");
    assert!(!missing.exists());

    // An existing chosen folder is used as is.
    let chosen = dir.join("chosen");
    std::fs::create_dir_all(&chosen).unwrap();
    let resolved = resolve_backup_folder(&db_path, Some(chosen.to_string_lossy().to_string())).unwrap();
    assert_eq!(resolved, chosen);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t34_review_a1_old_schema_copy_is_migrated_before_replacement() {
    let dir = temp_dir("a1-old-schema");
    let db_path = dir.join("traceteam.db");
    let live = make_database_with_employees(&db_path, 2);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();
    let identity = read_identity(&live).unwrap();
    drop(live);

    // Build a real old copy: only migration 001 is applied, schema_version = 1.
    let old_path = copies.join("traceteam-2026-11-01.db");
    let old = Connection::open(&old_path).unwrap();
    apply_single_migration_for_tests(&old, 1).unwrap();
    old.execute(
        "INSERT INTO meta(id, schema_version, dataset_id, generation_id, rev, as_of_day) VALUES (1, 1, 'ds-old', 'gen-old', 0, '2026-11-01')",
        [],
    )
    .unwrap();
    old.execute(
        "INSERT INTO workspace_settings(id, jira_base_url, trash_retention_days, standard_workday_minutes, hide_children_of_discussed) VALUES (1, '', 30, 480, 1)",
        [],
    )
    .unwrap();
    drop(old);

    let outcome = restore_database(&db_path, &old_path, &copies, &identity).unwrap();
    assert!(outcome.safety_copy.is_file());
    let restored = Connection::open(&db_path).unwrap();
    let version: i64 = restored
        .query_row("SELECT schema_version FROM meta WHERE id = 1", [], |row| row.get(0))
        .unwrap();
    assert_eq!(version, latest_version(), "восстановленная старая копия обновлена до текущей схемы");
    let cycles_table: i64 = restored
        .query_row("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'cycles'", [], |row| row.get(0))
        .unwrap();
    assert_eq!(cycles_table, 1);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t34_sidecars_of_copies_are_not_listed_as_backups() {
    let dir = temp_dir("sidecars-list");
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();
    let name = "traceteam-manual-2026-12-07T10-30-00.db";
    std::fs::write(copies.join(name), b"not a database").unwrap();
    std::fs::write(copies.join(format!("{name}-wal")), b"").unwrap();
    std::fs::write(copies.join(format!("{name}-shm")), b"shm").unwrap();
    std::fs::write(copies.join("traceteam-safety-traceteam.db-shm"), b"shm").unwrap();
    std::fs::write(copies.join(".traceteam-2026-12-07.db.tmp-wal"), b"").unwrap();

    assert_eq!(classify(&format!("{name}-wal")), None);
    assert_eq!(classify(&format!("{name}-shm")), None);
    assert_eq!(classify("traceteam-safety-traceteam.db-shm"), None);
    let listed: Vec<String> = list_backups(&copies).into_iter().map(|entry| entry.name).collect();
    assert_eq!(listed, vec![name.to_string()]);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t34_checking_a_copy_leaves_no_sidecar_files_in_the_backup_folder() {
    let dir = temp_dir("sidecars-fs");
    let db_path = dir.join("traceteam.db");
    let conn = make_database(&db_path);
    configure(&conn).unwrap();
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();

    let entry = run_manual_backup(&conn, &copies, "2026-12-07T10-30-00").unwrap();
    verify_database_file(&entry.path).unwrap();
    verify_restore_source(&entry.path).unwrap();

    let mut names: Vec<String> = std::fs::read_dir(&copies)
        .unwrap()
        .map(|item| item.unwrap().file_name().to_string_lossy().to_string())
        .collect();
    names.sort();
    assert_eq!(
        names,
        vec!["traceteam-manual-2026-12-07T10-30-00.db".to_string()],
        "после копии и проверки в папке копий не остаются -wal/-shm и временные файлы"
    );

    let identity = read_identity(&conn).unwrap();
    drop(conn);
    restore_database(&db_path, &entry.path, &copies, &identity).unwrap();
    assert!(!dir.join(".traceteam.restore-wal").exists());
    assert!(!dir.join(".traceteam.restore-shm").exists());
    let after: Vec<String> = std::fs::read_dir(&copies)
        .unwrap()
        .map(|item| item.unwrap().file_name().to_string_lossy().to_string())
        .into_iter()
        .filter(|name| !name.starts_with("traceteam-safety-"))
        .collect();
    assert_eq!(after, vec!["traceteam-manual-2026-12-07T10-30-00.db".to_string()]);

    let _ = std::fs::remove_dir_all(&dir);
}
