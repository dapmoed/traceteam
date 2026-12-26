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
    classify, is_plain_sqlite_file, list_backups, list_backups_for_dataset, missed_backup_pending,
    rotate_daily_copies, run_daily_backup, run_manual_backup, verify_database_file, BackupKind,
    BackupValidity,
};
use traceteam_lib::db::migrate::{migrate_connection, MigrateOptions};
use traceteam_lib::db::restore::{
    read_identity, restore_database, restore_database_checked, restore_database_with_day,
    verify_restore_source,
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

    let dataset = dataset_of(&conn);
    let report = rotate_daily_copies(&copies, 2, &dataset).unwrap();
    assert_eq!(report.removed, 2);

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
        .map(|item| item.unwrap().file_name().to_string_lossy().into_owned())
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
        .map(|item| item.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|name| !name.starts_with("traceteam-safety-"))
        .collect();
    assert_eq!(after, vec!["traceteam-manual-2026-12-07T10-30-00.db".to_string()]);

    let _ = std::fs::remove_dir_all(&dir);
}

// ---------- R01 / R02 / R03 (review 25.12.2026) ----------

fn sha_bytes(path: &Path) -> String {
    sha_of(path)
}

fn dataset_of(conn: &Connection) -> String {
    conn.query_row("SELECT dataset_id FROM meta WHERE id = 1", [], |r| r.get(0)).unwrap()
}

#[test]
fn r01_rotation_keeps_foreign_files_and_reports_only_real_copies() {
    let dir = temp_dir("r01-rotation");
    let live_path = dir.join("traceteam.db");
    let live = make_database(&live_path);
    let dataset = dataset_of(&live);
    assert!(!dataset.is_empty());
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();

    // Own daily copies that the rotation may remove.
    run_daily_backup(&live, &copies, 30, "2026-12-20").unwrap();
    run_daily_backup(&live, &copies, 30, "2026-12-21").unwrap();

    // Foreign files and markers that look like copies by name only.
    let personal = copies.join("traceteam-000-personal.db");
    let archive = copies.join("traceteam-archive.db");
    let bad_date = copies.join("traceteam-2026-13-40.db");
    let bad_format = copies.join("traceteam-2026-12-1.db");
    std::fs::write(&personal, b"personal-markers").unwrap();
    std::fs::write(&archive, b"archive-markers").unwrap();
    std::fs::write(&bad_date, b"bad-date-markers").unwrap();
    std::fs::write(&bad_format, b"bad-format-markers").unwrap();

    // A valid SQLite file of another dataset with an exact daily name.
    let other_path = dir.join("other.db");
    let other = make_database(&other_path);
    let foreign_daily = copies.join("traceteam-2026-12-01.db");
    {
        drop(other);
        standard_copy(&other_path, &foreign_daily);
    }

    // A symlink with a daily name pointing at an outside file.
    #[cfg(unix)]
    let (symlink, target) = {
        let target = dir.join("target.txt");
        std::fs::write(&target, b"target-must-stay").unwrap();
        let symlink = copies.join("traceteam-2026-12-02.db");
        std::os::unix::fs::symlink(&target, &symlink).unwrap();
        (symlink, target)
    };

    let before_personal = sha_bytes(&personal);
    let before_archive = sha_bytes(&archive);
    let before_bad_date = sha_bytes(&bad_date);
    let before_bad_format = sha_bytes(&bad_format);
    let before_foreign = sha_bytes(&foreign_daily);
    #[cfg(unix)]
    let before_target = sha_bytes(&target);

    // The review probe: keep = 1 with the markers in the folder.
    let entry = run_daily_backup(&live, &copies, 1, "2026-12-25").unwrap();
    assert_eq!(entry.name, "traceteam-2026-12-25.db");
    assert!(entry.path.is_file());
    assert!(entry.size > 0);
    verify_database_file(&entry.path).unwrap();
    assert_eq!(employee_count(&entry.path), 1);
    assert_eq!(sha_bytes(&personal), before_personal);
    assert_eq!(sha_bytes(&archive), before_archive);
    assert_eq!(sha_bytes(&bad_date), before_bad_date);
    assert_eq!(sha_bytes(&bad_format), before_bad_format);
    assert_eq!(sha_bytes(&foreign_daily), before_foreign);
    #[cfg(unix)]
    {
        assert!(std::fs::symlink_metadata(&symlink).unwrap().file_type().is_symlink());
        assert_eq!(sha_bytes(&target), before_target);
    }
    // The old own daily copies are rotated, the newer one is kept.
    assert!(!copies.join("traceteam-2026-12-20.db").exists());
    assert!(!copies.join("traceteam-2026-12-21.db").exists());
    assert!(entry.path.is_file());

    // keep = 30: the same foreign files survive.
    run_daily_backup(&live, &copies, 30, "2026-12-25").unwrap();
    assert_eq!(sha_bytes(&personal), before_personal);
    assert_eq!(sha_bytes(&archive), before_archive);
    assert_eq!(sha_bytes(&foreign_daily), before_foreign);

    // An occupied exact daily name of another owner is a conflict, not success.
    let conflict = run_daily_backup(&live, &copies, 30, "2026-12-01").unwrap_err();
    assert!(conflict.0.contains("занят") || conflict.0.contains("другому") || conflict.0.contains("повреж"), "{}", conflict.0);
    assert_eq!(sha_bytes(&foreign_daily), before_foreign);

    // A wrong date is refused before any write.
    let invalid = run_daily_backup(&live, &copies, 30, "2026-12-99").unwrap_err();
    assert!(!invalid.0.is_empty());
    assert!(!copies.join("traceteam-2026-12-99.db").exists());

    drop(live);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Copies a database file together with a checkpointed snapshot.
fn standard_copy(src: &Path, dst: &Path) {
    let conn = Connection::open(src).unwrap();
    traceteam_lib::db::backup::backup_database(&conn, dst).unwrap();
}

#[cfg(unix)]
#[test]
fn r01_write_failure_keeps_old_copies_and_does_not_report_success() {
    use std::os::unix::fs::PermissionsExt;
    let dir = temp_dir("r01-readonly");
    let live_path = dir.join("traceteam.db");
    let live = make_database(&live_path);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();
    run_daily_backup(&live, &copies, 30, "2026-12-20").unwrap();
    let old = copies.join("traceteam-2026-12-20.db");
    let before = sha_bytes(&old);
    std::fs::set_permissions(&copies, std::fs::Permissions::from_mode(0o555)).unwrap();
    let result = run_daily_backup(&live, &copies, 1, "2026-12-25");
    std::fs::set_permissions(&copies, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert!(result.is_err(), "read-only folder must not report success");
    assert!(old.is_file());
    assert_eq!(sha_bytes(&old), before);
    assert!(!copies.join("traceteam-2026-12-25.db").exists());
    drop(live);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn r02_copy_without_workspace_settings_is_refused_and_live_stays() {
    let dir = temp_dir("r02-settings");
    let db_path = dir.join("traceteam.db");
    let live = make_database_with_employees(&db_path, 2);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();
    let source = run_daily_backup(&live, &copies, 30, "2026-12-20").unwrap().path;
    let identity_before = read_identity(&live).unwrap();
    let generation_before = identity_before.generation_id.clone();
    let mut slot = Some(live);

    // Remove the only workspace_settings row from the copy.
    let broken = Connection::open(&source).unwrap();
    broken.execute("DELETE FROM workspace_settings", []).unwrap();
    drop(broken);
    let source_sha = sha_bytes(&source);

    let verify = verify_restore_source(&source).unwrap_err();
    assert!(!verify.0.is_empty());
    let restore = traceteam_lib::commands::maintenance::restore_with_connection_at_day(
        &mut slot,
        &db_path,
        &copies,
        &source,
        Some("2026-12-25"),
    )
    .unwrap_err();
    assert_eq!(restore.code, "RESTORE_FAILED");
    // The source stayed byte-for-byte unchanged and no safety copy was made.
    assert_eq!(sha_bytes(&source), source_sha);
    let safety_count = list_backups(&copies)
        .into_iter()
        .filter(|entry| entry.kind == BackupKind::Safety)
        .count();
    assert_eq!(safety_count, 0);
    // The live database still has the same generation and can be read and written.
    let conn = slot.as_ref().unwrap();
    let workspace = traceteam_lib::db::workspace::read_workspace(conn).unwrap();
    assert_eq!(workspace.generation_id, generation_before);
    assert_eq!(workspace.employees.len(), 2);
    conn.execute(
        "INSERT INTO employees(id, role_id, full_name, color, archived_at) VALUES ('emp-w', ?1, 'Запись после отказа', '#66C58B', NULL)",
        rusqlite::params![ROLE_ID],
    )
    .unwrap();
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM employees WHERE id = 'emp-w'", [], |r| r.get(0)).unwrap();
    assert_eq!(count, 1);
    drop(slot);
    // The live data was not replaced by the copy: the extra record remains after reopening.
    let reopened = Connection::open(&db_path).unwrap();
    let count: i64 = reopened.query_row("SELECT COUNT(*) FROM employees WHERE id = 'emp-w'", [], |r| r.get(0)).unwrap();
    assert_eq!(count, 1);
    let generation_after: String = reopened
        .query_row("SELECT generation_id FROM meta WHERE id = 1", [], |r| r.get(0))
        .unwrap();
    assert_eq!(generation_after, generation_before);
    drop(reopened);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn r02_copy_without_mandatory_table_is_refused_before_replacement() {
    let dir = temp_dir("r02-table");
    let db_path = dir.join("traceteam.db");
    let live = make_database_with_employees(&db_path, 1);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();
    let source = run_daily_backup(&live, &copies, 30, "2026-12-20").unwrap().path;
    let identity_before = read_identity(&live).unwrap();
    drop(live);
    {
        let broken = Connection::open(&source).unwrap();
        broken.execute("DROP TABLE workspace_settings", []).unwrap();
    }
    let source_sha = sha_bytes(&source);
    assert!(verify_restore_source(&source).is_err());
    let err = restore_database_with_day(
        &db_path,
        &source,
        &copies,
        &identity_before,
        Some("2026-12-25"),
    )
    .unwrap_err();
    assert!(!err.0.is_empty());
    assert_eq!(sha_bytes(&source), source_sha);
    assert!(!dir.join(".traceteam.old").exists());
    let reopened = Connection::open(&db_path).unwrap();
    assert_eq!(traceteam_lib::db::workspace::read_workspace(&reopened).unwrap().generation_id, identity_before.generation_id);
    drop(reopened);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn r02_valid_old_schema_and_safety_copy_roundtrip() {
    let dir = temp_dir("r02-roundtrip");
    let db_path = dir.join("traceteam.db");
    let live = make_database_with_employees(&db_path, 4);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();
    let identity = read_identity(&live).unwrap();
    let source = run_daily_backup(&live, &copies, 30, "2026-12-20").unwrap().path;
    drop(live);
    // The copy passes verification now (full preparation and mandatory rows).
    verify_restore_source(&source).unwrap();
    let outcome = restore_database(&db_path, &source, &copies, &identity).unwrap();
    assert_eq!(employee_count(&db_path), 4);
    assert!(outcome.safety_copy.is_file());
    // 4 -> 0 -> 4 through an empty database and the safety copy.
    let empty_path = dir.join("empty.db");
    let empty = make_database(&empty_path);
    empty.execute("DELETE FROM employees", []).unwrap();
    drop(empty);
    let live2 = Connection::open(&db_path).unwrap();
    let identity2 = read_identity(&live2).unwrap();
    drop(live2);
    let zero = restore_database(&db_path, &empty_path, &copies, &identity2).unwrap();
    assert_eq!(employee_count(&db_path), 0);
    let live3 = Connection::open(&db_path).unwrap();
    let identity3 = read_identity(&live3).unwrap();
    drop(live3);
    restore_database(&db_path, &zero.safety_copy, &copies, &identity3).unwrap();
    assert_eq!(employee_count(&db_path), 4);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn r03_repeated_manual_and_pre_update_copies_get_unique_paths() {
    let dir = temp_dir("r03-manual");
    let live_path = dir.join("traceteam.db");
    let live = make_database(&live_path);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();
    let stamp = "2026-12-25-pre-update";
    let first = run_manual_backup(&live, &copies, stamp).unwrap();
    assert_eq!(employee_count(&first.path), 1);
    live.execute("UPDATE employees SET full_name = 'Иванов Илья' WHERE id = 'emp-1'", []).unwrap();
    let second = run_manual_backup(&live, &copies, stamp).unwrap();
    assert_ne!(first.path, second.path);
    assert_eq!(employee_count(&first.path), 1);
    let first_name: String = Connection::open(&first.path)
        .unwrap()
        .query_row("SELECT full_name FROM employees WHERE id = 'emp-1'", [], |r| r.get(0))
        .unwrap();
    let second_name: String = Connection::open(&second.path)
        .unwrap()
        .query_row("SELECT full_name FROM employees WHERE id = 'emp-1'", [], |r| r.get(0))
        .unwrap();
    assert_eq!(first_name, "Сидоров Алексей");
    assert_eq!(second_name, "Иванов Илья");
    // Two manual copies in the same second with different names of employees.
    let stamp2 = "2026-12-25T10-00-00";
    live.execute("UPDATE employees SET full_name = 'Петров Пётр' WHERE id = 'emp-1'", []).unwrap();
    let third = run_manual_backup(&live, &copies, stamp2).unwrap();
    live.execute("UPDATE employees SET full_name = 'Смирнов Олег' WHERE id = 'emp-1'", []).unwrap();
    let fourth = run_manual_backup(&live, &copies, stamp2).unwrap();
    let mut paths = vec![first.path.clone(), second.path.clone(), third.path.clone(), fourth.path.clone()];
    paths.sort();
    paths.dedup();
    assert_eq!(paths.len(), 4);
    for (path, expected) in [
        (&first.path, "Сидоров Алексей"),
        (&second.path, "Иванов Илья"),
        (&third.path, "Петров Пётр"),
        (&fourth.path, "Смирнов Олег"),
    ] {
        let name: String = Connection::open(path)
            .unwrap()
            .query_row("SELECT full_name FROM employees WHERE id = 'emp-1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(name, expected);
    }
    // Rotation of the daily copies never removes the manual ones.
    run_daily_backup(&live, &copies, 1, "2026-12-25").unwrap();
    for path in [&first.path, &second.path, &third.path, &fourth.path] {
        assert!(path.is_file(), "manual copy {} survived rotation", path.display());
        let kind = classify(path.file_name().unwrap().to_str().unwrap());
        assert_eq!(kind, Some(BackupKind::Manual));
    }
    drop(live);
    let _ = std::fs::remove_dir_all(&dir);
}

// ---------- R05 crash recovery ----------

#[test]
fn r05_crash_child() {
    if std::env::var("TRACETEAM_R05_CHILD").ok().as_deref() != Some("1") {
        return;
    }
    let db_path = PathBuf::from(std::env::var("R05_DB").unwrap());
    let source = PathBuf::from(std::env::var("R05_SOURCE").unwrap());
    let copies = PathBuf::from(std::env::var("R05_COPIES").unwrap());
    let live = Connection::open(&db_path).unwrap();
    let identity = read_identity(&live).unwrap();
    drop(live);
    let result = restore_database_with_day(&db_path, &source, &copies, &identity, Some("2026-12-25"));
    if result.is_ok() {
        eprintln!("R05 child finished without the requested crash");
        std::process::exit(0);
    }
    eprintln!("R05 child error: {:?}", result.err());
    std::process::exit(2);
}

#[test]
fn r05_interrupted_restore_is_recovered_on_startup() {
    use std::process::Command;
    use traceteam_lib::db::restore::RecoveryAction;
    let exe = std::env::current_exe().unwrap();
    for phase in ["prepared", "after_rename_old", "moved_old", "published", "before_cleanup"] {
        let dir = temp_dir(&format!("r05-{phase}"));
        let db_path = dir.join("traceteam.db");
        let copies = dir.join("copies");
        std::fs::create_dir_all(&copies).unwrap();
        let live = make_database_with_employees(&db_path, 2);
        let old_generation = read_identity(&live).unwrap().generation_id;
        configure(&live).unwrap();
        live.execute("UPDATE employees SET full_name = 'До восстановления' WHERE id = 'emp-1'", []).unwrap();
        drop(live);
        let source_path = dir.join("source.db");
        let source = make_database_with_employees(&source_path, 1);
        source.execute("UPDATE employees SET full_name = 'Из копии' WHERE id = 'emp-1'", []).unwrap();
        drop(source);
        let source_sha = sha_bytes(&source_path);

        let status = Command::new(&exe)
            .arg("--exact")
            .arg("r05_crash_child")
            .arg("--nocapture")
            .env("TRACETEAM_R05_CHILD", "1")
            .env("R05_DB", &db_path)
            .env("R05_SOURCE", &source_path)
            .env("R05_COPIES", &copies)
            .env("TRACETEAM_TEST_CRASH_PHASE", phase)
            .status()
            .unwrap();
        assert_eq!(status.code(), Some(77), "phase {phase} must stop the child process");
        let journal = dir.join(".traceteam.restore-state.json");
        assert!(journal.is_file(), "phase {phase}: journal is written before touching the database");
        // A stale WAL sidecar next to the working path must not be mixed into
        // the database that the next start opens.
        if phase == "moved_old" || phase == "after_rename_old" {
            assert!(!db_path.exists(), "phase {phase}: the live path is empty after moving to .old");
            std::fs::write(dir.join("traceteam.db-wal"), b"stale-wal").unwrap();
            std::fs::write(dir.join("traceteam.db-shm"), b"stale-shm").unwrap();
        }

        let first = traceteam_lib::db::recover_interrupted_restore(&db_path).unwrap();
        assert_ne!(first.action, RecoveryAction::None, "phase {phase}");
        assert!(first.message.is_some());
        let second = traceteam_lib::db::recover_interrupted_restore(&db_path).unwrap();
        assert_eq!(second.action, RecoveryAction::None, "phase {phase}: the second start is quiet");
        assert!(!journal.exists());

        // Two consecutive starts see one whole set with a consistent generation.
        let mut expected = None;
        for _ in 0..2 {
            let mut conn = traceteam_lib::db::open_connection(&db_path).unwrap();
            traceteam_lib::db::migrate::migrate_connection(
                &mut conn,
                Some(&db_path),
                &traceteam_lib::db::migrate::MigrateOptions::new("2026-12-25"),
            )
            .unwrap();
            let workspace = traceteam_lib::db::workspace::read_workspace(&conn).unwrap();
            let count = workspace.employees.len() as i64;
            let fingerprint = (count, workspace.generation_id.clone());
            match &expected {
                Some(value) => assert_eq!(value, &fingerprint, "phase {phase}: second start matches"),
                None => expected = Some(fingerprint),
            }
            drop(conn);
        }
        let (count, generation) = expected.unwrap();
        match phase {
            "prepared" => {
                assert_eq!(count, 2, "phase prepared keeps the former database");
                assert_eq!(generation, old_generation);
            }
            _ => {
                assert_eq!(count, 1, "phase {phase} opens the confirmed copy");
                assert_ne!(generation, old_generation, "phase {phase} has a new generation");
            }
        }
        assert_eq!(sha_bytes(&source_path), source_sha, "the source copy is unchanged");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[test]
fn r05_ambiguous_recovery_preserves_every_file_and_reports_it() {
    let dir = temp_dir("r05-ambiguous");
    let db_path = dir.join("traceteam.db");
    let old = dir.join(".traceteam.old");
    let staged = dir.join(".traceteam.restore");
    std::fs::write(&old, b"broken-old").unwrap();
    std::fs::write(&staged, b"broken-staged").unwrap();
    let journal = dir.join(".traceteam.restore-state.json");
    std::fs::write(
        &journal,
        r#"{"phase":"moved_old","stamp":"traceteam","old_name":".traceteam.old","staged_name":".traceteam.restore","safety_path":"/no-such-safety","new_generation":"gen-new"}"#,
    )
    .unwrap();
    let error = traceteam_lib::db::recover_interrupted_restore(&db_path).unwrap_err();
    assert!(error.0.contains("сохранены"), "unexpected error: {}", error.0);
    assert_eq!(std::fs::read(&old).unwrap(), b"broken-old");
    assert_eq!(std::fs::read(&staged).unwrap(), b"broken-staged");
    assert!(journal.is_file(), "the journal is kept for the next report");
    assert!(!db_path.exists(), "no empty database is created");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn r05_safety_copy_is_the_last_recovery_fallback() {
    let dir = temp_dir("r05-safety");
    let db_path = dir.join("traceteam.db");
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();
    let safety = copies.join("traceteam-safety-live.db");
    let safety_db = make_database_with_employees(&safety, 3);
    drop(safety_db);
    let old = dir.join(".traceteam.old");
    let staged = dir.join(".traceteam.restore");
    std::fs::write(&old, b"broken-old").unwrap();
    std::fs::write(&staged, b"broken-staged").unwrap();
    let journal = dir.join(".traceteam.restore-state.json");
    std::fs::write(
        &journal,
        format!(
            r#"{{"phase":"moved_old","stamp":"traceteam","old_name":".traceteam.old","staged_name":".traceteam.restore","safety_path":"{}","new_generation":"gen-new"}}"#,
            safety.to_string_lossy()
        ),
    )
    .unwrap();
    let report = traceteam_lib::db::recover_interrupted_restore(&db_path).unwrap();
    assert_eq!(report.action, traceteam_lib::db::restore::RecoveryAction::RestoredFromSafety);
    assert_eq!(employee_count(&db_path), 3);
    let kept_bytes: Vec<Vec<u8>> = std::fs::read_dir(&dir)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.is_file())
        .map(|path| std::fs::read(path).unwrap())
        .collect();
    assert!(kept_bytes.iter().any(|bytes| bytes == b"broken-old"));
    assert!(kept_bytes.iter().any(|bytes| bytes == b"broken-staged"));
    assert!(!old.exists());
    assert!(!staged.exists());
    assert!(!journal.exists());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn r06_restore_requires_the_checked_version_of_the_copy() {
    let dir = temp_dir("r06-fingerprint");
    let db_path = dir.join("traceteam.db");
    let live = make_database_with_employees(&db_path, 1);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();
    let source = run_daily_backup(&live, &copies, 30, "2026-12-20").unwrap().path;
    let identity = read_identity(&live).unwrap();
    let generation_before = identity.generation_id.clone();
    drop(live);
    // The checked version is captured before the file is replaced at the same path.
    let checked = traceteam_lib::db::backup::file_fingerprint(&source).unwrap();
    verify_restore_source(&source).unwrap();
    // Replace the contents with another valid copy at the same path.
    let replacement_dir = dir.join("replacement");
    std::fs::create_dir_all(&replacement_dir).unwrap();
    let source_other = make_database_with_employees(&replacement_dir.join("other.db"), 3);
    let replacement = replacement_dir.join("replacement.db");
    {
        let conn = Connection::open(replacement_dir.join("other.db")).unwrap();
        traceteam_lib::db::backup::backup_database(&conn, &replacement).unwrap();
    }
    drop(source_other);
    std::fs::copy(&replacement, &source).unwrap();
    let changed_sha = sha_bytes(&source);

    let error = restore_database_checked(
        &db_path,
        &source,
        &copies,
        &identity,
        Some("2026-12-25"),
        Some(&checked),
    )
    .unwrap_err();
    assert!(error.0.contains("изменилась после проверки"), "{}", error.0);
    assert_eq!(sha_bytes(&source), changed_sha);
    assert_eq!(employee_count(&db_path), 1);
    let live_after = Connection::open(&db_path).unwrap();
    let generation_after: String = live_after
        .query_row("SELECT generation_id FROM meta WHERE id = 1", [], |r| r.get(0))
        .unwrap();
    assert_eq!(generation_after, generation_before, "refused restore keeps the generation");
    drop(live_after);

    // After a repeated check the new version is restored.
    let new_fp = traceteam_lib::db::backup::file_fingerprint(&source).unwrap();
    assert_ne!(checked, new_fp);
    restore_database_checked(
        &db_path,
        &source,
        &copies,
        &identity,
        Some("2026-12-25"),
        Some(&new_fp),
    )
    .unwrap();
    assert_eq!(employee_count(&db_path), 3);
    let _ = std::fs::remove_dir_all(&dir);
}

// ---------- F01–F04, F18: the copies of the review 60393c3 ----------

/// The bytes of a file as a string.
fn bytes_of(path: &Path) -> Vec<u8> {
    std::fs::read(path).unwrap()
}

#[test]
fn f01_the_daily_copy_keeps_the_files_of_other_processes() {
    let dir = temp_dir("f01-markers");
    let db_path = dir.join("traceteam.db");
    let conn = make_database(&db_path);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();

    // The markers of another process: the names of the old scheme of the
    // publication. They must survive the daily copy byte for byte (F01).
    let tmp_marker = copies.join(".traceteam-2026-12-25.db.tmp");
    let old_marker = copies.join(".traceteam-2026-12-25.db.old");
    std::fs::write(&tmp_marker, b"sentinel-tmp").unwrap();
    std::fs::write(&old_marker, b"sentinel-old").unwrap();
    let before_tmp = bytes_of(&tmp_marker);
    let before_old = bytes_of(&old_marker);

    let entry = run_daily_backup(&conn, &copies, 30, "2026-12-25").unwrap();
    assert!(entry.path.is_file());
    assert_eq!(bytes_of(&tmp_marker), before_tmp, "F01: the .tmp marker of another process is kept");
    assert_eq!(bytes_of(&old_marker), before_old, "F01: the .old marker of another process is kept");
    assert!(verify_restore_source(&entry.path).is_ok());

    // A foreign file at the place of the candidate is a conflict, not a
    // success, and it is not overwritten (F01).
    let foreign = copies.join("traceteam-2026-12-26.db");
    std::fs::write(&foreign, b"not-a-database").unwrap();
    let refused = run_daily_backup(&conn, &copies, 30, "2026-12-26").unwrap_err();
    assert!(!refused.0.is_empty());
    assert_eq!(bytes_of(&foreign), b"not-a-database".to_vec());

    // A directory at the place of the candidate stays a directory (F01).
    let as_dir = copies.join("traceteam-2026-12-27.db");
    std::fs::create_dir_all(&as_dir).unwrap();
    std::fs::write(as_dir.join("inside.txt"), b"inside").unwrap();
    let refused = run_daily_backup(&conn, &copies, 30, "2026-12-27").unwrap_err();
    assert!(!refused.0.is_empty());
    assert!(as_dir.is_dir());
    assert_eq!(bytes_of(&as_dir.join("inside.txt")), b"inside".to_vec());

    // A symlink at the place of the candidate stays a symlink (F01).
    #[cfg(unix)]
    {
        let target = dir.join("target.db");
        std::fs::write(&target, b"target-bytes").unwrap();
        let link = copies.join("traceteam-2026-12-28.db");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        let refused = run_daily_backup(&conn, &copies, 30, "2026-12-28").unwrap_err();
        assert!(!refused.0.is_empty());
        assert!(std::fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
        assert_eq!(bytes_of(&target), b"target-bytes".to_vec());
    }

    drop(conn);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn f01_the_stopped_publication_keeps_the_previous_copy_whole() {
    use std::process::Command;
    let dir = temp_dir("f01-crash");
    let db_path = dir.join("traceteam.db");
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();
    let live = make_database(&db_path);
    let dataset = dataset_of(&live);
    let first = run_daily_backup(&live, &copies, 30, "2026-12-25").unwrap();
    let before = bytes_of(&first.path);
    let marker = copies.join(".traceteam-2026-12-25.db.old");
    std::fs::write(&marker, b"sentinel-old").unwrap();
    drop(live);

    // The child process stops right before the publication of the copy.
    let exe = std::env::current_exe().unwrap();
    let status = Command::new(&exe)
        .arg("--exact")
        .arg("f01_crash_child")
        .arg("--nocapture")
        .env("TRACETEAM_F01_CHILD", "1")
        .env("F01_DB", &db_path)
        .env("F01_COPIES", &copies)
        .env("TRACETEAM_TEST_CRASH_PHASE", "backup_at_rename")
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(77), "the child process stops before the publication");

    // After the restart the previous copy is whole and the foreign file of
    // another process is untouched (F01).
    let after = bytes_of(&first.path);
    assert_eq!(after, before, "F01: the previous copy is whole after the interruption");
    assert_eq!(bytes_of(&marker), b"sentinel-old".to_vec());
    let _ = dataset;

    // The next copy is made normally.
    let live = Connection::open(&db_path).unwrap();
    let entry = run_daily_backup(&live, &copies, 30, "2026-12-25").unwrap();
    assert!(verify_restore_source(&entry.path).is_ok());
    drop(live);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn f01_crash_child() {
    if std::env::var("TRACETEAM_F01_CHILD").is_err() {
        return;
    }
    let db_path = PathBuf::from(std::env::var("F01_DB").unwrap());
    let copies = PathBuf::from(std::env::var("F01_COPIES").unwrap());
    let conn = Connection::open(&db_path).unwrap();
    let _ = run_daily_backup(&conn, &copies, 30, "2026-12-25");
}

#[test]
fn f02_the_damaged_copy_does_not_take_the_place_of_a_good_one() {
    let dir = temp_dir("f02-damaged");
    let db_path = dir.join("traceteam.db");
    let conn = make_database(&db_path);
    let dataset = dataset_of(&conn);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();

    let good_24 = run_daily_backup(&conn, &copies, 30, "2026-12-24").unwrap();
    let damaged_25 = run_daily_backup(&conn, &copies, 30, "2026-12-25").unwrap();
    let good_26 = run_daily_backup(&conn, &copies, 30, "2026-12-26").unwrap();

    // The copy of the 25th loses the mandatory settings: it cannot be
    // restored any more.
    {
        let broken = Connection::open(&damaged_25.path).unwrap();
        broken.execute("DELETE FROM workspace_settings", []).unwrap();
    }

    // The damaged copy is marked and does not take the place of a good one.
    let entries = list_backups_for_dataset(&copies, Some(&dataset));
    let damaged_entry = entries.iter().find(|entry| entry.name == damaged_25.name).unwrap();
    assert_eq!(damaged_entry.validity, BackupValidity::Invalid);
    assert!(damaged_entry.reason.is_some());
    assert!(damaged_entry.owned, "F02: the copy is ours, it is only not usable");

    // keep = 2: the good copies of the 24th and the 26th stay, the damaged one
    // is kept and reported.
    let report = rotate_daily_copies(&copies, 2, &dataset).unwrap();
    assert_eq!(report.removed, 0);
    assert!(report.invalid.contains(&damaged_25.name));
    assert!(good_24.path.is_file(), "F02: the good copy of the 24th stays");
    assert!(good_26.path.is_file(), "F02: the good copy of the 26th stays");
    assert!(damaged_25.path.is_file(), "F02: the damaged copy is kept");

    // keep = 1: the oldest good copy is removed, the damaged one stays.
    let report = rotate_daily_copies(&copies, 1, &dataset).unwrap();
    assert_eq!(report.removed, 1);
    assert!(!good_24.path.exists());
    assert!(good_26.path.is_file());
    assert!(damaged_25.path.is_file());

    drop(conn);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn f02_the_copy_of_another_dataset_does_not_take_the_place_of_a_good_one() {
    let dir = temp_dir("f02-foreign");
    let db_path = dir.join("traceteam.db");
    let conn = make_database(&db_path);
    let dataset = dataset_of(&conn);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();

    let good = run_daily_backup(&conn, &copies, 30, "2026-12-24").unwrap();
    // A valid copy of another dataset with the name of a daily copy.
    let other_path = dir.join("other.db");
    let other = make_database(&other_path);
    drop(other);
    let foreign = copies.join("traceteam-2026-12-25.db");
    standard_copy(&other_path, &foreign);

    let report = rotate_daily_copies(&copies, 1, &dataset).unwrap();
    assert_eq!(report.removed, 0, "F02: the copy of another dataset is not counted");
    assert!(good.path.is_file());
    assert!(foreign.is_file(), "F02: the copy of another dataset stays");
    let entries = list_backups_for_dataset(&copies, Some(&dataset));
    let foreign_entry = entries
        .iter()
        .find(|entry| entry.name == foreign.file_name().unwrap().to_string_lossy())
        .unwrap();
    assert!(!foreign_entry.owned);
    assert_eq!(foreign_entry.validity, BackupValidity::Valid);

    drop(conn);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn f02_the_daily_copy_does_not_overwrite_a_damaged_file_of_the_same_name() {
    let dir = temp_dir("f02-occupied");
    let db_path = dir.join("traceteam.db");
    let conn = make_database(&db_path);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();

    let entry = run_daily_backup(&conn, &copies, 30, "2026-12-25").unwrap();
    {
        let broken = Connection::open(&entry.path).unwrap();
        broken.execute("DELETE FROM workspace_settings", []).unwrap();
    }
    let before = bytes_of(&entry.path);

    // The copy of the day is refused: the damaged file is kept and the reason
    // is reported (F02).
    let refused = run_daily_backup(&conn, &copies, 30, "2026-12-25").unwrap_err();
    assert!(refused.0.contains("непригоден"), "F02: the reason is shown: {}", refused.0);
    assert_eq!(bytes_of(&entry.path), before, "F02: the damaged file is not overwritten");

    drop(conn);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn f03_the_source_of_the_restore_must_be_a_copy_of_the_folder() {
    let dir = temp_dir("f03-source");
    let db_path = dir.join("traceteam.db");
    let conn = make_database(&db_path);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();
    let entry = run_daily_backup(&conn, &copies, 30, "2026-12-25").unwrap();

    // The copy of the folder is allowed.
    let allowed =
        traceteam_lib::commands::maintenance::resolve_restore_source(&copies, &entry.path.to_string_lossy())
            .unwrap();
    assert_eq!(allowed, entry.path);

    // A file of another folder is not (F03).
    let other_dir = dir.join("other");
    std::fs::create_dir_all(&other_dir).unwrap();
    let other_copy = other_dir.join(entry.name.clone());
    std::fs::copy(&entry.path, &other_copy).unwrap();
    let refused = traceteam_lib::commands::maintenance::resolve_restore_source(
        &copies,
        &other_copy.to_string_lossy(),
    )
    .unwrap_err();
    assert_eq!(refused.code, "RESTORE_SOURCE_NOT_ALLOWED");
    assert!(refused.message.contains("не является копией"));

    // A file with an unknown name is not a copy of the folder (F03).
    let unknown = copies.join("readme.txt");
    std::fs::write(&unknown, b"hello").unwrap();
    let refused =
        traceteam_lib::commands::maintenance::resolve_restore_source(&copies, &unknown.to_string_lossy())
            .unwrap_err();
    assert_eq!(refused.code, "RESTORE_SOURCE_NOT_ALLOWED");

    drop(conn);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn f04_the_check_fixes_the_version_of_the_file() {
    let dir = temp_dir("f04-fingerprint");
    let db_path = dir.join("traceteam.db");
    let conn = make_database(&db_path);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();
    let entry = run_daily_backup(&conn, &copies, 30, "2026-12-25").unwrap();

    // The fingerprint is the one of the checked file.
    let fingerprint = traceteam_lib::db::restore::verify_restore_source_with_fingerprint(&entry.path).unwrap();
    assert_eq!(fingerprint, sha_of(&entry.path));

    // The file is replaced by another copy of the same size: the restore with
    // the old fingerprint is refused (F04).
    let other_path = dir.join("other.db");
    let other = make_database(&other_path);
    other.execute("UPDATE employees SET full_name = 'Другой' WHERE id = 'emp-1'", []).unwrap();
    drop(other);
    assert_eq!(
        std::fs::metadata(&other_path).unwrap().len(),
        std::fs::metadata(&entry.path).unwrap().len(),
        "F04: the two copies have the same size"
    );
    std::fs::copy(&other_path, &entry.path).unwrap();

    let identity = read_identity(&conn).unwrap();
    drop(conn);
    let refused = restore_database_checked(
        &db_path,
        &entry.path,
        &copies,
        &identity,
        Some("2026-12-25"),
        Some(fingerprint.as_str()),
    )
    .unwrap_err();
    assert!(
        refused.0.contains("изменилась после проверки"),
        "F04: the replaced file is refused: {}",
        refused.0
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn f18_the_rotation_checks_every_copy_once() {
    let dir = temp_dir("f18-checks");
    let db_path = dir.join("traceteam.db");
    let conn = make_database(&db_path);
    let dataset = dataset_of(&conn);
    let copies = dir.join("copies");
    std::fs::create_dir_all(&copies).unwrap();

    for index in 0..11 {
        let day = format!("2026-11-{:02}", index + 1);
        run_daily_backup(&conn, &copies, 30, &day).unwrap();
    }
    let files = std::fs::read_dir(&copies).unwrap().count();

    let before = traceteam_lib::db::backup::verify_count();
    let report = rotate_daily_copies(&copies, 2, &dataset).unwrap();
    let checks = traceteam_lib::db::backup::verify_count() - before;

    assert_eq!(report.removed, 9);
    // One check of every copy and one quick check of every removed copy: the
    // archive is not checked several times any more (F18).
    assert!(
        checks <= files as u64 + report.removed as u64,
        "F18: {checks} checks for {files} files and {} removals",
        report.removed
    );

    drop(conn);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn g01_rotation_requires_full_workspace_and_g15_focus_is_bounded() {
    use traceteam_lib::db::backup::{run_daily_backup_copy, scheduled_entries, verify_count};
    let dir = temp_dir("g01");
    let live = make_database(&dir.join("live.db"));
    let dataset = dataset_of(&live);
    let good = run_daily_backup_copy(&live, &dir, "2026-12-01").unwrap();
    let bad = run_daily_backup_copy(&live, &dir, "2026-12-02").unwrap();
    Connection::open(&bad.path).unwrap()
        .execute_batch("ALTER TABLE employees RENAME COLUMN full_name TO old_name").unwrap();
    let report = rotate_daily_copies(&dir, 1, &dataset).unwrap();
    assert_eq!(report.removed, 0);
    assert_eq!(report.invalid, [bad.name]);
    verify_restore_source(&good.path).unwrap();
    assert!(verify_restore_source(&bad.path).is_err());
    let before = verify_count();
    for _ in 0..10 {
        let entries = scheduled_entries(&dir, &["2026-12-02".into(), "2026-12-03".into()], &dataset);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].validity, BackupValidity::Invalid);
    }
    assert_eq!(verify_count() - before, 10);
    drop(live);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn g02_g03_existing_migration_restore_and_journal_files_survive() {
    use traceteam_lib::db::backup::backup_before_migration;
    let dir = temp_dir("g02");
    let path = dir.join("live.db");
    let live = make_database(&path);
    let identity = read_identity(&live).unwrap();
    drop(live);
    let markers = ["live.pre-migration-v1.bak.db", ".live.restore", ".live.old", ".live.restore-state.json.tmp"];
    for name in markers { std::fs::write(dir.join(name), b"personal").unwrap(); }
    let a = backup_before_migration(&path, 1, Some(&dir)).unwrap();
    let b = backup_before_migration(&path, 1, Some(&dir)).unwrap();
    assert_ne!(a, b);
    verify_restore_source(&a).unwrap();
    let journal = dir.join(".live.restore-state.json");
    std::fs::write(&journal, b"existing").unwrap();
    assert!(restore_database(&path, &b, &dir, &identity).is_err());
    assert_eq!(bytes_of(&journal), b"existing");
    std::fs::remove_file(journal).unwrap();
    restore_database(&path, &b, &dir, &identity).unwrap();
    for name in markers { assert_eq!(bytes_of(&dir.join(name)), b"personal"); }
    std::fs::remove_dir_all(dir).unwrap();
}
