//! SQLite backup helpers using the Online Backup API with verification (T07/T34).
use rusqlite::{backup::Backup, Connection};
use std::path::{Path, PathBuf};
use std::time::Duration;

#[derive(Debug)]
pub struct BackupError(pub String);

impl std::fmt::Display for BackupError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.0)
    }
}

impl std::error::Error for BackupError {}

fn sidecar_path(path: &Path, suffix: &str) -> PathBuf {
    PathBuf::from(format!("{}{suffix}", path.to_string_lossy()))
}

fn remove_sidecars(path: &Path) {
    for suffix in ["-wal", "-shm"] {
        let _ = std::fs::remove_file(sidecar_path(path, suffix));
    }
}

/// Runs a read-only check on a database file without leaving SQLite sidecars
/// next to it. SQLite can create `-wal`/`-shm` for a WAL-mode file even when
/// it is opened read-only; copies are single files, so sidecars created by
/// the check are removed (pre-existing ones are kept).
pub(crate) fn with_read_only_no_sidecars<T>(
    path: &Path,
    f: impl FnOnce(&Connection) -> Result<T, BackupError>,
) -> Result<T, BackupError> {
    let wal = sidecar_path(path, "-wal");
    let shm = sidecar_path(path, "-shm");
    let had_wal = wal.exists();
    let had_shm = shm.exists();
    let result = (|| -> Result<T, BackupError> {
        let conn = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|e| BackupError(format!("Не удалось открыть копию базы: {e}")))?;
        f(&conn)
    })();
    if !had_wal {
        let _ = std::fs::remove_file(&wal);
    }
    if !had_shm {
        let _ = std::fs::remove_file(&shm);
    }
    result
}

/// Verify integrity and foreign keys of a database file.
pub fn verify_database_file(path: &Path) -> Result<(), BackupError> {
    with_read_only_no_sidecars(path, |conn| {
        let integrity: String = conn
            .query_row("PRAGMA integrity_check", [], |row| row.get(0))
            .map_err(|e| BackupError(format!("Копия повреждена: проверка целостности не выполнена ({e})")))?;
        if integrity != "ok" {
            return Err(BackupError(format!("Копия повреждена: {integrity}")));
        }
        let mut stmt = conn
            .prepare("PRAGMA foreign_key_check")
            .map_err(|e| BackupError(format!("Ошибка проверки внешних ключей: {e}")))?;
        let mut rows = stmt
            .query([])
            .map_err(|e| BackupError(format!("Ошибка проверки внешних ключей: {e}")))?;
        if rows.next().map_err(|e| BackupError(e.to_string()))?.is_some() {
            return Err(BackupError("Копия содержит нарушения внешних ключей".into()));
        }
        Ok(())
    })
}

/// Copy a live database with SQLite Online Backup API to a temporary file,
/// verify it, then atomically publish it at `dest`.
pub fn backup_database(conn: &Connection, dest: &Path) -> Result<(), BackupError> {
    let parent = dest.parent().ok_or_else(|| BackupError("Некорректный путь копии".into()))?;
    if !parent.exists() {
        return Err(BackupError("Папка для копии недоступна".into()));
    }
    let file_name = dest.file_name().and_then(|n| n.to_str()).unwrap_or("backup.db");
    let tmp: PathBuf = parent.join(format!(".{file_name}.tmp"));
    if tmp.exists() {
        let _ = std::fs::remove_file(&tmp);
    }
    let result = (|| -> Result<(), BackupError> {
        {
            let mut dst = Connection::open(&tmp).map_err(|e| BackupError(format!("Не удалось создать временную копию: {e}")))?;
            let backup = Backup::new(conn, &mut dst).map_err(|e| BackupError(format!("Не удалось запустить копирование: {e}")))?;
            backup
                .run_to_completion(64, Duration::from_millis(1), None)
                .map_err(|e| BackupError(format!("Копирование прервано: {e}")))?;
        }
        verify_database_file(&tmp)?;
        // Публикация без потери прежней копии: она остаётся на месте, пока новая
        // не встанет на её место; при ошибке прежняя копия возвращается.
        let old = parent.join(format!(".{file_name}.old"));
        if old.exists() {
            let _ = std::fs::remove_file(&old);
        }
        let had_dest = dest.exists();
        if had_dest {
            std::fs::rename(dest, &old).map_err(|e| {
                BackupError(format!("Не удалось заменить копию: {e}"))
            })?;
        }
        if let Err(e) = std::fs::rename(&tmp, dest) {
            if had_dest {
                let _ = std::fs::rename(&old, dest);
            }
            return Err(BackupError(format!("Не удалось опубликовать копию: {e}")));
        }
        if had_dest {
            let _ = std::fs::remove_file(&old);
        }
        Ok(())
    })();
    // The temporary file and all sidecars it could have produced are ours;
    // they must not remain in the folder of the backups on success or failure.
    let _ = std::fs::remove_file(&tmp);
    remove_sidecars(&tmp);
    if result.is_err() {
        let old = parent.join(format!(".{file_name}.old"));
        if old.exists() && !dest.exists() {
            let _ = std::fs::rename(&old, dest);
        }
    }
    result
}

/// Create a backup before applying pending migrations.
pub fn backup_before_migration(db_path: &Path, current_version: i64, backup_dir: Option<&Path>) -> Result<PathBuf, BackupError> {
    let dir = backup_dir.map(|p| p.to_path_buf()).unwrap_or_else(|| {
        db_path.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| PathBuf::from("."))
    });
    if !dir.exists() {
        return Err(BackupError("Папка резервных копий недоступна".into()));
    }
    let stem = db_path.file_stem().and_then(|s| s.to_str()).unwrap_or("traceteam");
    let dest = dir.join(format!("{stem}.pre-migration-v{current_version}.bak.db"));
    let conn = Connection::open(db_path).map_err(|e| BackupError(format!("Не удалось открыть базу для копирования: {e}")))?;
    backup_database(&conn, &dest)?;
    Ok(dest)
}

// ---------- Daily and manual copies, the rotation of the daily copies (T34) ----------

/// Kind of a copy of the database.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BackupKind {
    Daily,
    Manual,
    PreMigration,
    Safety,
}

/// One copy of the database in the folder of the copies.
#[derive(Debug, Clone)]
pub struct BackupEntry {
    pub path: PathBuf,
    pub kind: BackupKind,
    pub name: String,
    pub size: u64,
}

/// The name of the daily copy of the day.
pub fn daily_file_name(day: &str) -> String {
    format!("traceteam-{day}.db")
}

/// The name of the manual copy of the moment.
pub fn manual_file_name(stamp: &str) -> String {
    format!("traceteam-manual-{stamp}.db")
}

/// The kind of a copy by its name.
pub fn classify(name: &str) -> Option<BackupKind> {
    // Только сам файл копии: служебные `-wal`/`-shm` и временные файлы
    // рядом с ним не являются копиями и не показываются в списке.
    if !name.ends_with(".db") {
        return None;
    }
    if name.starts_with("traceteam-manual-") {
        Some(BackupKind::Manual)
    } else if name.contains("pre-migration") {
        Some(BackupKind::PreMigration)
    } else if name.starts_with("traceteam-safety-") {
        Some(BackupKind::Safety)
    } else if name.starts_with("traceteam-") {
        Some(BackupKind::Daily)
    } else {
        None
    }
}

/// The copies of the database in the folder, the daily ones last.
pub fn list_backups(dir: &Path) -> Vec<BackupEntry> {
    let mut entries: Vec<BackupEntry> = Vec::new();
    let Ok(read) = std::fs::read_dir(dir) else {
        return entries;
    };
    for item in read.flatten() {
        let path = item.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()).map(|n| n.to_string()) else { continue };
        let Some(kind) = classify(&name) else { continue };
        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        entries.push(BackupEntry { path, kind, name, size });
    }
    entries.sort_by(|a, b| a.name.cmp(&b.name));
    entries
}

/// The daily copies that are older than the given number are removed. The
/// manual copies are never removed by the rotation.
pub fn rotate_daily_copies(dir: &Path, keep: usize) -> Result<usize, BackupError> {
    let mut daily: Vec<BackupEntry> = list_backups(dir).into_iter().filter(|e| e.kind == BackupKind::Daily).collect();
    if daily.len() <= keep {
        return Ok(0);
    }
    // The names of the daily copies begin with the date, so the order is chronological.
    daily.sort_by(|a, b| a.name.cmp(&b.name));
    let outdated = daily.len() - keep;
    let mut removed = 0;
    for entry in daily.into_iter().take(outdated) {
        std::fs::remove_file(&entry.path).map_err(|e| BackupError(format!("Не удалось удалить устаревшую копию: {e}")))?;
        removed += 1;
    }
    Ok(removed)
}

/// Creates the daily copy of the day and rotates the older daily copies. The
/// rotation happens only after a successful copy: a failure keeps every copy.
pub fn run_daily_backup(conn: &Connection, dir: &Path, keep: usize, day: &str) -> Result<BackupEntry, BackupError> {
    if !dir.is_dir() {
        return Err(BackupError("Папка резервных копий недоступна".into()));
    }
    let dest = dir.join(daily_file_name(day));
    backup_database(conn, &dest)?;
    rotate_daily_copies(dir, keep)?;
    let size = std::fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
    Ok(BackupEntry { path: dest, kind: BackupKind::Daily, name: daily_file_name(day), size })
}

/// Creates the manual copy of the moment. The manual copies are not rotated.
pub fn run_manual_backup(conn: &Connection, dir: &Path, stamp: &str) -> Result<BackupEntry, BackupError> {
    if !dir.is_dir() {
        return Err(BackupError("Папка резервных копий недоступна".into()));
    }
    let name = manual_file_name(stamp);
    let dest = dir.join(&name);
    backup_database(conn, &dest)?;
    let size = std::fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
    Ok(BackupEntry { path: dest, kind: BackupKind::Manual, name, size })
}

/// Whether the copy of the day is missing: the application was closed and the
/// daily copy was not made.
pub fn missed_backup_pending(dir: &Path, day: &str) -> bool {
    !dir.join(daily_file_name(day)).exists()
}

/// The copy of the database is not encrypted: the file starts with the header
/// of SQLite.
pub fn is_plain_sqlite_file(path: &Path) -> bool {
    let Ok(mut file) = std::fs::File::open(path) else { return false };
    use std::io::Read;
    let mut header = [0u8; 16];
    if file.read_exact(&mut header).is_err() {
        return false;
    }
    &header[..15] == b"SQLite format 3"
}
