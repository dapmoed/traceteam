//! F18 — измерение стоимости обхода папки копий и ротации.
//!
//! Диагностическая проба: печатает числа и ничего не утверждает. Копируется
//! в `src-tauri/tests/` и запускается вручную:
//!
//! ```sh
//! cp docs/superpowers/plans/evidence/2026-12-25-60393c3/F18/measure_f18.rs \
//!    src-tauri/tests/measure_f18.rs
//! cargo test --locked --manifest-path src-tauri/Cargo.toml --test measure_f18 -- --nocapture
//! ```
//!
//! Измеряется одно и то же на одной и той же фикстуре: файлы копий одного
//! размера в одной временной папке.
use std::{fs, time::Instant};

use rusqlite::Connection;

use traceteam_lib::db::backup::{
    backup_database, current_dataset_id, list_backups_for_dataset, rotate_daily_copies,
    rotate_daily_copies_protected, run_daily_backup, run_daily_backup_copy, verify_count,
};
use traceteam_lib::db::migrate::{migrate_connection, MigrateOptions};

fn day(index: usize) -> String {
    // 2026-01-01 + index days, без календарной библиотеки.
    let base = 367; // 2026-01-01 is day 367 of 2024-01-01 epoch shift
    let total = base + index;
    let mut year = 2024;
    let mut remaining = total;
    loop {
        let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
        let days = if leap { 366 } else { 365 };
        if remaining < days {
            break;
        }
        remaining -= days;
        year += 1;
    }
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let mut lengths = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if leap {
        lengths[1] = 29;
    }
    let mut month = 0usize;
    while remaining >= lengths[month] {
        remaining -= lengths[month];
        month += 1;
    }
    format!("{year:04}-{:02}-{:02}", month + 1, remaining + 1)
}

#[test]
fn measure() {
    let dir = std::env::temp_dir().join(format!("tt-f18-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&dir).unwrap();
    let db_path = dir.join("main.db");
    let mut conn = Connection::open(&db_path).unwrap();
    migrate_connection(&mut conn, Some(&db_path), &MigrateOptions::new("2026-12-25")).unwrap();
    let dataset_id = current_dataset_id(&conn).unwrap();

    // Фикстура: 365 дневных копий одного размера.
    let copies_dir = dir.join("copies");
    fs::create_dir_all(&copies_dir).unwrap();
    let mut size = 0u64;
    for index in 0..365usize {
        let name = format!("traceteam-{}.db", day(index));
        let path = copies_dir.join(name);
        backup_database(&conn, &path).unwrap();
        size = fs::metadata(&path).unwrap().len();
    }
    println!("fixture: 365 copies, {size} bytes each");

    // 1. Обход папки без ротации: 2, 11, 31, 365 файлов.
    for target in [2usize, 11, 31, 365] {
        let subset = dir.join(format!("subset-{target}"));
        fs::create_dir_all(&subset).unwrap();
        for index in 0..target {
            let name = format!("traceteam-{}.db", day(index));
            fs::copy(copies_dir.join(&name), subset.join(name)).unwrap();
        }
        let before = verify_count();
        let start = Instant::now();
        let listed = list_backups_for_dataset(&subset, Some(&dataset_id));
        let elapsed = start.elapsed();
        let checks = verify_count() - before;
        println!(
            "scan n={target} listed={} time_us={} verify_checks={checks}",
            listed.len(),
            elapsed.as_micros()
        );
    }

    // G15. Повторный фокус окна при наличии двух последних копий.
    let days = [day(363), day(364)];
    let before = verify_count();
    let start = Instant::now();
    for _ in 0..10 {
        let entries = traceteam_lib::db::backup::scheduled_entries(&copies_dir, &days, &dataset_id);
        assert_eq!(entries.len(), 2);
    }
    let checks = verify_count() - before;
    println!("focus n=365 runs=10 time_us={} verify_checks={checks}", start.elapsed().as_micros());
    assert_eq!(checks, 20);

    // 2. Ротация с лимитом 30 на 365 копиях: сколько раз проверяется архив.
    let rotation_dir = dir.join("rotation");
    fs::create_dir_all(&rotation_dir).unwrap();
    for index in 0..365usize {
        let name = format!("traceteam-{}.db", day(index));
        fs::copy(copies_dir.join(&name), rotation_dir.join(name)).unwrap();
    }
    let before = verify_count();
    let start = Instant::now();
    let report = rotate_daily_copies(&rotation_dir, 30, &dataset_id).unwrap();
    let elapsed = start.elapsed();
    let checks = verify_count() - before;
    println!(
        "rotate keep=30 removed={} invalid={} deferred={} time_us={} verify_checks={checks}",
        report.removed,
        report.invalid.len(),
        report.deferred.len(),
        elapsed.as_micros()
    );

    // 3. Догоняющая копия при 365 копиях: полный путь команды, который держит
    //    общую блокировку базы в текущей реализации.
    let daily_dir = dir.join("daily");
    fs::create_dir_all(&daily_dir).unwrap();
    for index in 0..365usize {
        let name = format!("traceteam-{}.db", day(index));
        fs::copy(copies_dir.join(&name), daily_dir.join(name)).unwrap();
    }
    let before = verify_count();
    let start = Instant::now();
    let entry = run_daily_backup_copy(&conn, &daily_dir, &day(400)).unwrap();
    let copy_elapsed = start.elapsed();
    let copy_checks = verify_count() - before;
    // The rotation is a separate step: it is made after the lock of the
    // working database is released (F18).
    let before = verify_count();
    let start = Instant::now();
    let report = rotate_daily_copies_protected(&daily_dir, 30, &dataset_id, Some(&entry.path)).unwrap();
    let rotate_elapsed = start.elapsed();
    let rotate_checks = verify_count() - before;
    println!(
        "daily_backup keep=30 lock_hold_us={} copy_checks={copy_checks} rotate_us={} rotate_checks={rotate_checks} removed={}",
        copy_elapsed.as_micros(),
        rotate_elapsed.as_micros(),
        report.removed
    );
    // The whole path for the comparison with the old implementation.
    let before = verify_count();
    let start = Instant::now();
    run_daily_backup(&conn, &daily_dir, 30, &day(401)).unwrap();
    let elapsed = start.elapsed();
    let checks = verify_count() - before;
    println!(
        "daily_backup_full keep=30 lock_hold_us={} verify_checks={checks}",
        elapsed.as_micros()
    );

    // 4. Пять повторов обхода для медианы и разброса.
    let mut times = Vec::new();
    for _ in 0..5 {
        let start = Instant::now();
        let _ = list_backups_for_dataset(&rotation_dir, Some(&dataset_id));
        times.push(start.elapsed().as_micros());
    }
    println!("scan repeat_us={times:?}");

    drop(conn);
    fs::remove_dir_all(dir).unwrap();
}
