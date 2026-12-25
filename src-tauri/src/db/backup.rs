//! SQLite backup helpers using the Online Backup API with verification (T07/T34).
use rusqlite::{backup::Backup, Connection};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::util::is_date_only;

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

fn is_regular_file(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|meta| meta.file_type().is_file())
        .unwrap_or(false)
}

/// Whether the path is a regular file (a symlink or a directory is not).
pub fn backup_is_regular_file(path: &Path) -> bool {
    is_regular_file(path)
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

/// SHA-256 of the file contents: the version of a chosen copy (R06).
pub fn file_fingerprint(path: &Path) -> Result<String, BackupError> {
    if !is_regular_file(path) {
        return Err(BackupError("Файл копии не найден или не является обычным файлом".into()));
    }
    let mut file = File::open(path).map_err(|e| BackupError(format!("Не удалось открыть копию: {e}")))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer).map_err(|e| BackupError(format!("Не удалось прочитать копию: {e}")))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn check_readable_copy(path: &Path) -> Result<u64, BackupError> {
    let meta = fs::symlink_metadata(path)
        .map_err(|e| BackupError(format!("Не удалось прочитать сведения о копии: {e}")))?;
    if !meta.file_type().is_file() {
        return Err(BackupError("Копия не является обычным файлом".into()));
    }
    if meta.len() == 0 {
        return Err(BackupError("Копия пустая: файл нулевого размера".into()));
    }
    verify_database_file(path)?;
    Ok(meta.len())
}

/// Writes a verified temporary copy of the live database next to `dest`.
fn write_verified_tmp(conn: &Connection, dest: &Path) -> Result<PathBuf, BackupError> {
    let parent = dest.parent().ok_or_else(|| BackupError("Некорректный путь копии".into()))?;
    if !parent.is_dir() {
        return Err(BackupError("Папка для копии недоступна".into()));
    }
    let file_name = dest
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| BackupError("Некорректное имя копии".into()))?;
    let tmp: PathBuf = parent.join(format!(".{file_name}.tmp"));
    if is_regular_file(&tmp) {
        let _ = std::fs::remove_file(&tmp);
    }
    let result = (|| -> Result<(), BackupError> {
        {
            let mut dst = Connection::open(&tmp)
                .map_err(|e| BackupError(format!("Не удалось создать временную копию: {e}")))?;
            let backup = Backup::new(conn, &mut dst)
                .map_err(|e| BackupError(format!("Не удалось запустить копирование: {e}")))?;
            backup
                .run_to_completion(64, Duration::from_millis(1), None)
                .map_err(|e| BackupError(format!("Копирование прервано: {e}")))?;
        }
        let size = check_readable_copy(&tmp)?;
        if size == 0 {
            return Err(BackupError("Создана пустая копия: запись не подтверждена".into()));
        }
        Ok(())
    })();
    match result {
        Ok(()) => Ok(tmp),
        Err(error) => {
            let _ = std::fs::remove_file(&tmp);
            remove_sidecars(&tmp);
            Err(error)
        }
    }
}

/// Replaces `dest` with the verified temporary file. Only a regular file of
/// the expected dataset may be replaced when `owner` is set; any other file
/// at that path is a conflict and stays untouched.
fn publish_replace(tmp: &Path, dest: &Path, owner: Option<&str>) -> Result<u64, BackupError> {
    let parent = dest.parent().ok_or_else(|| BackupError("Некорректный путь копии".into()))?;
    let file_name = dest
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| BackupError("Некорректное имя копии".into()))?;
    if let Ok(meta) = fs::symlink_metadata(dest) {
        if !meta.file_type().is_file() {
            let _ = std::fs::remove_file(tmp);
            return Err(BackupError(format!(
                "Файл {file_name} с таким именем не является обычным файлом; копия не записана"
            )));
        }
        if let Some(expected) = owner {
            if !backup_belongs_to(dest, expected) {
                let _ = std::fs::remove_file(tmp);
                return Err(BackupError(format!(
                    "Файл {file_name} принадлежит другому набору или повреждён; копия не записана"
                )));
            }
        }
    }
    let old = parent.join(format!(".{file_name}.old"));
    if is_regular_file(&old) {
        let _ = std::fs::remove_file(&old);
    }
    let had_dest = fs::symlink_metadata(dest).is_ok();
    if had_dest {
        std::fs::rename(dest, &old).map_err(|e| {
            let _ = std::fs::remove_file(tmp);
            BackupError(format!("Не удалось заменить копию: {e}"))
        })?;
    }
    if let Err(e) = std::fs::rename(tmp, dest) {
        if had_dest {
            let _ = std::fs::rename(&old, dest);
        }
        let _ = std::fs::remove_file(tmp);
        return Err(BackupError(format!("Не удалось опубликовать копию: {e}")));
    }
    // The published copy is readable and of non-zero size; otherwise the old
    // copy is returned and the operation is reported as a failure.
    let checked = check_readable_copy(dest);
    let size = match checked {
        Ok(size) => size,
        Err(error) => {
            let _ = std::fs::remove_file(dest);
            if had_dest {
                let _ = std::fs::rename(&old, dest);
            }
            return Err(error);
        }
    };
    if had_dest {
        let _ = std::fs::remove_file(&old);
    }
    Ok(size)
}

/// Copy a live database with SQLite Online Backup API to a temporary file,
/// verify it, then atomically publish it at `dest`.
pub fn backup_database(conn: &Connection, dest: &Path) -> Result<(), BackupError> {
    let tmp = write_verified_tmp(conn, dest)?;
    publish_replace(&tmp, dest, None).map(|_| ())
}

/// Creates a new copy at a unique path in `dir` without replacing any existing
/// file (R03). The base name is used as is; collisions get `-2`, `-3`, ...
fn backup_database_new(conn: &Connection, dir: &Path, base_name: &str) -> Result<PathBuf, BackupError> {
    let stem = base_name.strip_suffix(".db").unwrap_or(base_name);
    for index in 1..=10_000 {
        let file_name = if index == 1 {
            format!("{stem}.db")
        } else {
            format!("{stem}-{index}.db")
        };
        let dest = dir.join(&file_name);
        // Any existing entry (regular file, directory, symlink) reserves the name.
        if fs::symlink_metadata(&dest).is_ok() {
            continue;
        }
        let tmp = write_verified_tmp(conn, &dest)?;
        let published = (|| -> Result<(), BackupError> {
            match std::fs::hard_link(&tmp, &dest) {
                Ok(()) => Ok(()),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                    Err(BackupError("__NAME_TAKEN__".into()))
                }
                Err(_) => {
                    // Filesystems without hard links: reserve the name first
                    // with create_new, then fill the reserved file.
                    let mut out = match OpenOptions::new().write(true).create_new(true).open(&dest) {
                        Ok(file) => file,
                        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                            return Err(BackupError("__NAME_TAKEN__".into()));
                        }
                        Err(error) => {
                            return Err(BackupError(format!("Не удалось опубликовать копию: {error}")));
                        }
                    };
                    let copy_result = (|| -> Result<(), BackupError> {
                        let mut input = File::open(&tmp)
                            .map_err(|e| BackupError(format!("Не удалось открыть временную копию: {e}")))?;
                        std::io::copy(&mut input, &mut out)
                            .map_err(|e| BackupError(format!("Не удалось опубликовать копию: {e}")))?;
                        out.sync_all()
                            .map_err(|e| BackupError(format!("Не удалось сохранить копию: {e}")))?;
                        Ok(())
                    })();
                    drop(out);
                    if let Err(error) = copy_result {
                        let _ = fs::remove_file(&dest);
                        return Err(error);
                    }
                    check_readable_copy(&dest)?;
                    Ok(())
                }
            }
        })();
        let _ = fs::remove_file(&tmp);
        remove_sidecars(&tmp);
        match published {
            Ok(()) => return Ok(dest),
            Err(error) if error.0 == "__NAME_TAKEN__" => continue,
            Err(error) => return Err(error),
        }
    }
    Err(BackupError("Не удалось подобрать свободное имя для копии".into()))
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
    /// The copy is a regular verified database of the current dataset; only
    /// such daily copies may be removed by the rotation (R01).
    pub owned: bool,
}

/// The name of the daily copy of the day.
pub fn daily_file_name(day: &str) -> String {
    format!("traceteam-{day}.db")
}

/// The name of the manual copy of the moment.
pub fn manual_file_name(stamp: &str) -> String {
    format!("traceteam-manual-{stamp}.db")
}

/// The kind of a copy by its name. The daily copy has exactly the date in its
/// name (R01): other `traceteam-*.db` files are unknown and stay untouched.
pub fn classify(name: &str) -> Option<BackupKind> {
    if !name.ends_with(".db") {
        return None;
    }
    if name.starts_with("traceteam-manual-") {
        Some(BackupKind::Manual)
    } else if name.contains("pre-migration") {
        Some(BackupKind::PreMigration)
    } else if name.starts_with("traceteam-safety-") {
        Some(BackupKind::Safety)
    } else if let Some(day) = name.strip_suffix(".db").and_then(|stem| stem.strip_prefix("traceteam-")) {
        if is_date_only(day) { Some(BackupKind::Daily) } else { None }
    } else {
        None
    }
}

/// The dataset id of the live database.
pub fn current_dataset_id(conn: &Connection) -> Result<String, BackupError> {
    let dataset: String = conn
        .query_row("SELECT dataset_id FROM meta WHERE id = 1", [], |row| row.get(0))
        .map_err(|e| BackupError(format!("Не удалось прочитать набор данных базы: {e}")))?;
    if dataset.trim().is_empty() {
        return Err(BackupError("В базе не указан набор данных".into()));
    }
    Ok(dataset)
}

/// The dataset id stored inside a copy, confirmed by integrity and foreign key
/// checks. Anything that is not a readable database of TraceTeam is `None`.
pub fn backup_dataset_id(path: &Path) -> Option<String> {
    if !is_regular_file(path) {
        return None;
    }
    verify_database_file(path).ok()?;
    let dataset = with_read_only_no_sidecars(path, |conn| {
        let dataset: String = conn
            .query_row("SELECT dataset_id FROM meta WHERE id = 1", [], |row| row.get(0))
            .map_err(|e| BackupError(e.to_string()))?;
        if dataset.trim().is_empty() {
            return Err(BackupError("empty dataset".into()));
        }
        Ok(dataset)
    })
    .ok()?;
    Some(dataset)
}

/// Whether the file is a readable copy of the given dataset.
pub fn backup_belongs_to(path: &Path, dataset_id: &str) -> bool {
    backup_dataset_id(path).as_deref() == Some(dataset_id)
}

/// The copies of the database in the folder. Only regular files with a known
/// name are listed; symlinks, directories and unknown names are skipped.
pub fn list_backups_for_dataset(dir: &Path, dataset_id: Option<&str>) -> Vec<BackupEntry> {
    let mut entries: Vec<BackupEntry> = Vec::new();
    let Ok(read) = std::fs::read_dir(dir) else {
        return entries;
    };
    for item in read.flatten() {
        let path = item.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()).map(|n| n.to_string()) else { continue };
        let Some(kind) = classify(&name) else { continue };
        let Ok(meta) = std::fs::symlink_metadata(&path) else { continue };
        if !meta.file_type().is_file() {
            continue;
        }
        let owned = match dataset_id {
            Some(expected) => backup_belongs_to(&path, expected),
            None => kind != BackupKind::Daily || backup_dataset_id(&path).is_some(),
        };
        entries.push(BackupEntry { path, kind, name, size: meta.len(), owned });
    }
    entries.sort_by(|a, b| a.name.cmp(&b.name));
    entries
}

/// The copies of the database in the folder, the daily ones last.
pub fn list_backups(dir: &Path) -> Vec<BackupEntry> {
    list_backups_for_dataset(dir, None)
}

/// The daily copies that are older than the given number are removed. The
/// manual copies are never removed by the rotation. Only verified copies of
/// the same dataset are removed; unknown, damaged, symlinked or foreign files
/// stay (R01).
pub fn rotate_daily_copies(dir: &Path, keep: usize, dataset_id: &str) -> Result<usize, BackupError> {
    rotate_daily_copies_protected(dir, keep, dataset_id, None)
}

fn rotate_daily_copies_protected(
    dir: &Path,
    keep: usize,
    dataset_id: &str,
    protect: Option<&Path>,
) -> Result<usize, BackupError> {
    let keep = keep.max(1);
    let mut daily: Vec<BackupEntry> = list_backups_for_dataset(dir, Some(dataset_id))
        .into_iter()
        .filter(|entry| entry.kind == BackupKind::Daily && entry.owned)
        .collect();
    if daily.len() <= keep {
        return Ok(0);
    }
    daily.sort_by(|a, b| a.name.cmp(&b.name));
    // Validate every candidate before removing any of them.
    let mut candidates = Vec::new();
    for entry in daily {
        if protect.map(|path| path == entry.path).unwrap_or(false) {
            continue;
        }
        if !entry.path.is_file()
            || !is_regular_file(&entry.path)
            || classify(&entry.name) != Some(BackupKind::Daily)
            || !backup_belongs_to(&entry.path, dataset_id)
        {
            continue;
        }
        candidates.push(entry);
    }
    // `remaining` is the number of owned daily copies including the protected
    // one; it is recomputed from the folder to keep the limit exact.
    let mut remaining = list_backups_for_dataset(dir, Some(dataset_id))
        .into_iter()
        .filter(|entry| entry.kind == BackupKind::Daily && entry.owned)
        .count();
    let mut removed = 0;
    for entry in candidates {
        if remaining <= keep {
            break;
        }
        match std::fs::remove_file(&entry.path) {
            Ok(()) => {
                remaining -= 1;
                removed += 1;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                remaining -= 1;
            }
            Err(error) => {
                return Err(BackupError(format!("Не удалось удалить устаревшую копию: {error}")));
            }
        }
    }
    Ok(removed)
}

/// Creates the daily copy of the day and rotates the older daily copies. The
/// rotation happens only after a successful copy: a failure keeps every copy.
pub fn run_daily_backup(conn: &Connection, dir: &Path, keep: usize, day: &str) -> Result<BackupEntry, BackupError> {
    if !is_date_only(day) {
        return Err(BackupError(format!("Некорректная дата дневной копии: {day}")));
    }
    if !dir.is_dir() {
        return Err(BackupError("Папка резервных копий недоступна".into()));
    }
    let dataset_id = current_dataset_id(conn)?;
    let name = daily_file_name(day);
    let dest = dir.join(&name);
    if fs::symlink_metadata(&dest).is_ok() && !backup_belongs_to(&dest, &dataset_id) {
        return Err(BackupError(format!(
            "Файл {name} занят другим файлом или копией другого набора; копия не записана"
        )));
    }
    let tmp = write_verified_tmp(conn, &dest)?;
    let size = publish_replace(&tmp, &dest, Some(&dataset_id))?;
    // The new copy must stay readable after the rotation as well.
    rotate_daily_copies_protected(dir, keep, &dataset_id, Some(&dest))?;
    let size_after = check_readable_copy(&dest).map_err(|e| {
        BackupError(format!("Новая копия не подтверждена после ротации: {}", e.0))
    })?;
    Ok(BackupEntry {
        path: dest,
        kind: BackupKind::Daily,
        name,
        size: size_after.max(size),
        owned: true,
    })
}

/// Creates the manual copy of the moment at a unique path. The manual copies
/// are not rotated and never replace an existing file (R03).
pub fn run_manual_backup(conn: &Connection, dir: &Path, stamp: &str) -> Result<BackupEntry, BackupError> {
    if !dir.is_dir() {
        return Err(BackupError("Папка резервных копий недоступна".into()));
    }
    if stamp.trim().is_empty()
        || stamp.contains('/')
        || stamp.contains('\\')
        || stamp.contains("..")
        || stamp.contains('\0')
    {
        return Err(BackupError("Некорректное имя ручной копии".into()));
    }
    let base = manual_file_name(stamp);
    let dest = backup_database_new(conn, dir, &base)?;
    let name = dest
        .file_name()
        .and_then(|n| n.to_str())
        .map(|n| n.to_string())
        .ok_or_else(|| BackupError("Некорректное имя ручной копии".into()))?;
    let size = check_readable_copy(&dest)?;
    Ok(BackupEntry { path: dest, kind: BackupKind::Manual, name, size, owned: true })
}

/// Whether the copy of the day is missing: the application was closed and the
/// daily copy was not made. A zero-size or unreadable file is not a copy.
pub fn missed_backup_pending(dir: &Path, day: &str) -> bool {
    let path = dir.join(daily_file_name(day));
    check_readable_copy(&path).is_err()
}

/// The copy of the database is not encrypted: the file starts with the header
/// of SQLite.
pub fn is_plain_sqlite_file(path: &Path) -> bool {
    let Ok(mut file) = File::open(path) else { return false };
    let mut header = [0u8; 16];
    if file.read_exact(&mut header).is_err() {
        return false;
    }
    &header[..15] == b"SQLite format 3"
}
