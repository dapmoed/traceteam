//! SQLite backup helpers using the Online Backup API with verification (T07/T34).
use rusqlite::{backup::Backup, Connection};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use crate::util::is_date_only;

thread_local! {
    /// The number of the full checks of the copies in this thread (F18). The
    /// rotation must not repeat the check of the same bytes several times: the
    /// counter makes the number of the checks observable in the tests and in
    /// the measurements. The counter is per thread, so the parallel tests do
    /// not add their checks to each other.
    static VERIFY_COUNT: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
}

/// The number of the full checks of the copies in this thread.
pub fn verify_count() -> u64 {
    VERIFY_COUNT.with(|count| count.get())
}

/// Adds one to the counter of the full checks of the copies.
pub(crate) fn count_verify() {
    VERIFY_COUNT.with(|count| count.set(count.get() + 1));
}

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
    count_verify();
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
/// The temporary file has a unique name and is created exclusively, so a
/// foreign file with the same name is never touched (F01). The file is closed
/// and checked before it is published.
fn write_verified_tmp(conn: &Connection, dest: &Path) -> Result<PathBuf, BackupError> {
    let parent = dest.parent().ok_or_else(|| BackupError("Некорректный путь копии".into()))?;
    if !parent.is_dir() {
        return Err(BackupError("Папка для копии недоступна".into()));
    }
    let file_name = dest
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| BackupError("Некорректное имя копии".into()))?;
    let mut tmp: Option<PathBuf> = None;
    for _ in 0..64 {
        let candidate = parent.join(unique_artifact_name(file_name, "tmp"));
        match OpenOptions::new().write(true).create_new(true).open(&candidate) {
            Ok(file) => {
                // The name is reserved exclusively and the file is closed: the
                // copy is written into a path of this operation only.
                drop(file);
                tmp = Some(candidate);
                break;
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => {
                return Err(BackupError(format!("Не удалось создать временную копию: {error}")));
            }
        }
    }
    let tmp = tmp.ok_or_else(|| {
        BackupError("Не удалось создать временную копию: имя занято другим процессом".into())
    })?;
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
            // Only the artifacts of this operation are cleaned.
            let _ = std::fs::remove_file(&tmp);
            remove_sidecars(&tmp);
            Err(error)
        }
    }
}

/// The name of a temporary artifact of the operation: it is unique, so the
/// files of other processes and of other operations are never overwritten
/// (F01).
fn unique_artifact_name(file_name: &str, kind: &str) -> String {
    let token = uuid::Uuid::new_v4().simple().to_string();
    format!(".{file_name}.{kind}-{}", &token[..12])
}

/// Replaces `dest` with the verified temporary file. Only a regular file of
/// the expected dataset may be replaced when `owner` is set; any other file
/// at that path is a conflict and stays untouched.
fn publish_replace(tmp: &Path, dest: &Path, owner: Option<&str>) -> Result<u64, BackupError> {
    // Test-only crash point: the child test process stops right before the
    // publication of the copy (F01).
    crate::db::restore::crash_if_requested("backup_before_publish");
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
    let had_dest = fs::symlink_metadata(dest).is_ok();
    // The former copy is moved aside under a name of this operation: a foreign
    // file with the fixed name `.old` is never deleted (F01).
    let old = parent.join(unique_artifact_name(file_name, "old"));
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

/// The state of the usability of a copy (F02). The ownership of a copy and its
/// usability are two different things: a copy of another dataset is not ours,
/// and a copy of our dataset can be unusable (the mandatory data is missing).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BackupValidity {
    /// The copy can be restored.
    Valid,
    /// The copy is readable, but it cannot be restored: the mandatory data of
    /// the workspace is missing or damaged.
    Invalid,
    /// The copy could not be checked: no access to the file or an unreadable
    /// file. The result of the check is unknown, so the copy is kept.
    Unknown,
}

impl BackupValidity {
    /// The name of the state for the interface.
    pub fn as_str(self) -> &'static str {
        match self {
            BackupValidity::Valid => "valid",
            BackupValidity::Invalid => "invalid",
            BackupValidity::Unknown => "unknown",
        }
    }
}

/// The result of the check of one copy.
#[derive(Debug, Clone)]
pub struct CopyProbe {
    /// The dataset of the copy, if it could be read.
    pub dataset_id: Option<String>,
    /// The state of the usability of the copy.
    pub validity: BackupValidity,
    /// The reason of the refusal, shown to the user.
    pub reason: Option<String>,
}

/// One copy of the database in the folder of the copies.
#[derive(Debug, Clone)]
pub struct BackupEntry {
    pub path: PathBuf,
    pub kind: BackupKind,
    pub name: String,
    pub size: u64,
    /// The copy is a regular database of the current dataset; only such daily
    /// copies may be removed by the rotation (R01).
    pub owned: bool,
    /// The copy can be restored (F02).
    pub validity: BackupValidity,
    /// The reason why the copy cannot be restored (F02).
    pub reason: Option<String>,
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

/// The result of the check of the copy.
enum ProbeFailure {
    /// The copy cannot be restored.
    Invalid(String),
    /// The copy could not be checked.
    Unknown(String),
}

/// Checks one copy of the database without changing it (F02). The file is
/// opened read-only: the integrity, the foreign keys and the mandatory rows of
/// the workspace are checked in one pass. The check of the application
/// structure is the same one that `verify_restore_source` uses, so the state
/// of the copy and the result of the restore agree.
pub fn probe_copy(path: &Path) -> CopyProbe {
    if !is_regular_file(path) {
        return CopyProbe {
            dataset_id: None,
            validity: BackupValidity::Unknown,
            reason: Some("Файл копии не найден или не является обычным файлом".into()),
        };
    }
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) => {
            return CopyProbe {
                dataset_id: None,
                validity: BackupValidity::Unknown,
                reason: Some(format!("Не удалось прочитать сведения о копии: {error}")),
            }
        }
    };
    if meta.len() == 0 {
        return CopyProbe {
            dataset_id: None,
            validity: BackupValidity::Invalid,
            reason: Some("Копия пустая: файл нулевого размера".into()),
        };
    }
    let wal = sidecar_path(path, "-wal");
    let shm = sidecar_path(path, "-shm");
    let had_wal = wal.exists();
    let had_shm = shm.exists();
    let mut dataset: Option<String> = None;
    let outcome = (|| -> Result<String, ProbeFailure> {
        let conn = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|e| ProbeFailure::Unknown(format!("Не удалось открыть копию базы: {e}")))?;
        count_verify();
        let integrity: String = conn
            .query_row("PRAGMA integrity_check", [], |row| row.get(0))
            .map_err(|e| ProbeFailure::Unknown(format!("Проверка целостности не выполнена: {e}")))?;
        if integrity != "ok" {
            return Err(ProbeFailure::Invalid(format!("Копия повреждена: {integrity}")));
        }
        let mut stmt = conn
            .prepare("PRAGMA foreign_key_check")
            .map_err(|e| ProbeFailure::Unknown(format!("Ошибка проверки внешних ключей: {e}")))?;
        let mut rows = stmt
            .query([])
            .map_err(|e| ProbeFailure::Unknown(format!("Ошибка проверки внешних ключей: {e}")))?;
        if rows
            .next()
            .map_err(|e| ProbeFailure::Unknown(e.to_string()))?
            .is_some()
        {
            return Err(ProbeFailure::Invalid(
                "Копия содержит нарушения внешних ключей".into(),
            ));
        }
        drop(rows);
        drop(stmt);
        // The set of the copy is read before the check of the mandatory rows:
        // the ownership of the copy and its usability are separate things
        // (F02).
        let dataset_id: String = conn
            .query_row("SELECT dataset_id FROM meta WHERE id = 1", [], |row| row.get(0))
            .map_err(|e| ProbeFailure::Invalid(format!("Нет набора данных копии: {e}")))?;
        if dataset_id.trim().is_empty() {
            return Err(ProbeFailure::Invalid("В копии не указан набор данных".into()));
        }
        dataset = Some(dataset_id.clone());
        let meta_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM meta", [], |row| row.get(0))
            .map_err(|e| ProbeFailure::Invalid(format!("Нет метаданных копии: {e}")))?;
        if meta_count != 1 {
            return Err(ProbeFailure::Invalid(format!(
                "Записей метаданных {meta_count}, ожидалась 1"
            )));
        }
        let settings_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM workspace_settings", [], |row| row.get(0))
            .map_err(|e| ProbeFailure::Invalid(format!("Нет настроек копии: {e}")))?;
        if settings_count != 1 {
            return Err(ProbeFailure::Invalid(format!(
                "Записей настроек рабочего пространства {settings_count}, ожидалась 1"
            )));
        }
        Ok(dataset_id)
    })();
    if !had_wal {
        let _ = std::fs::remove_file(&wal);
    }
    if !had_shm {
        let _ = std::fs::remove_file(&shm);
    }
    match outcome {
        Ok(dataset_id) => CopyProbe {
            dataset_id: Some(dataset_id),
            validity: BackupValidity::Valid,
            reason: None,
        },
        Err(ProbeFailure::Invalid(reason)) => CopyProbe {
            dataset_id: dataset,
            validity: BackupValidity::Invalid,
            reason: Some(reason),
        },
        Err(ProbeFailure::Unknown(reason)) => CopyProbe {
            dataset_id: dataset,
            validity: BackupValidity::Unknown,
            reason: Some(reason),
        },
    }
}

/// The identity of a copy that is read without the full check: the dataset of
/// the copy and the size and the time of the file. It is used right before the
/// deletion of a candidate: the file must still be the same one (F18).
fn quick_identity(path: &Path) -> Result<(String, u64, SystemTime), String> {
    let meta = fs::metadata(path).map_err(|e| e.to_string())?;
    let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
    let conn = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| e.to_string())?;
    let dataset_id: String = conn
        .query_row("SELECT dataset_id FROM meta WHERE id = 1", [], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    Ok((dataset_id, meta.len(), modified))
}

/// The copies of the database in the folder. Only regular files with a known
/// name are listed; symlinks, directories and unknown names are skipped. The
/// ownership and the usability of every copy are checked once (F02).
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
        let probe = probe_copy(&path);
        let owned = match dataset_id {
            Some(expected) => probe.dataset_id.as_deref() == Some(expected),
            None => kind != BackupKind::Daily || probe.dataset_id.is_some(),
        };
        entries.push(BackupEntry {
            path,
            kind,
            name,
            size: meta.len(),
            owned,
            validity: probe.validity,
            reason: probe.reason,
        });
    }
    entries.sort_by(|a, b| a.name.cmp(&b.name));
    entries
}

/// The copies of the database in the folder, the daily ones last.
pub fn list_backups(dir: &Path) -> Vec<BackupEntry> {
    list_backups_for_dataset(dir, None)
}

/// The names of the copies in the folder. The walk is cheap: the files are not
/// opened and not checked. It is used to confirm that the file chosen by the
/// user is one of the copies of the resolved folder (F03).
pub fn backup_names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    let Ok(read) = std::fs::read_dir(dir) else {
        return names;
    };
    for item in read.flatten() {
        let path = item.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()).map(|n| n.to_string()) else { continue };
        if classify(&name).is_none() {
            continue;
        }
        let Ok(meta) = std::fs::symlink_metadata(&path) else { continue };
        if !meta.file_type().is_file() {
            continue;
        }
        names.push(name);
    }
    names.sort();
    names
}

/// The result of the rotation of the daily copies.
#[derive(Debug, Clone, Default)]
pub struct RotationReport {
    /// The number of the removed copies.
    pub removed: usize,
    /// The copies that cannot be restored: they are kept and shown (F02).
    pub invalid: Vec<String>,
    /// The copies whose deletion was postponed: no access to the file or the
    /// file has changed since the check (F02, F18).
    pub deferred: Vec<String>,
}

/// The daily copies that are older than the given number are removed. The
/// manual copies are never removed by the rotation. Only the copies of the
/// same dataset that can be restored are counted and removed; unknown,
/// damaged, symlinked or foreign files stay (R01, F02).
pub fn rotate_daily_copies(dir: &Path, keep: usize, dataset_id: &str) -> Result<RotationReport, BackupError> {
    rotate_daily_copies_protected(dir, keep, dataset_id, None)
}

/// The rotation of the daily copies with the protection of one file. The walk
/// of the folder and the check of the copies happen outside the lock of the
/// working database (F18): the check of every copy is made once and the
/// candidate is checked again right before its deletion.
pub fn rotate_daily_copies_protected(
    dir: &Path,
    keep: usize,
    dataset_id: &str,
    protect: Option<&Path>,
) -> Result<RotationReport, BackupError> {
    let keep = keep.max(1);
    let mut report = RotationReport::default();
    // 1. The names and the sizes of the daily copies: the check of the files is
    //    made once, outside the lock of the working database.
    let mut candidates: Vec<(PathBuf, String, u64, SystemTime)> = Vec::new();
    let Ok(read) = std::fs::read_dir(dir) else {
        return Ok(report);
    };
    for item in read.flatten() {
        let path = item.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()).map(|n| n.to_string()) else { continue };
        if classify(&name) != Some(BackupKind::Daily) {
            continue;
        }
        let Ok(meta) = std::fs::symlink_metadata(&path) else { continue };
        if !meta.file_type().is_file() {
            continue;
        }
        let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        candidates.push((path, name, meta.len(), modified));
    }
    candidates.sort_by(|a, b| a.1.cmp(&b.1));

    // 2. One check of every copy. The limit counts only the own copies that can
    //    be restored: a damaged copy does not take the place of a good one.
    let mut usable: Vec<(PathBuf, String, u64, SystemTime)> = Vec::new();
    for (path, name, size, modified) in candidates {
        let probe = probe_copy(&path);
        if probe.validity == BackupValidity::Invalid {
            report.invalid.push(name);
            continue;
        }
        if probe.validity == BackupValidity::Unknown {
            report.deferred.push(name);
            continue;
        }
        if probe.dataset_id.as_deref() != Some(dataset_id) {
            // The copy of another dataset: it is not ours and it stays.
            continue;
        }
        usable.push((path, name, size, modified));
    }
    if usable.len() <= keep {
        return Ok(report);
    }
    let excess = usable.len() - keep;
    for (path, name, size, modified) in usable.into_iter().take(excess) {
        if protect.map(|protected| protected == path).unwrap_or(false) {
            continue;
        }
        // 3. The candidate is checked right before the deletion: the file must
        //    still be the same one and it must still belong to the set.
        match quick_identity(&path) {
            Ok((id, current_size, current_modified)) => {
                if id != dataset_id || current_size != size || current_modified != modified {
                    report.deferred.push(name);
                    continue;
                }
            }
            Err(error) => {
                report.deferred.push(format!("{name}: {error}"));
                continue;
            }
        }
        match std::fs::remove_file(&path) {
            Ok(()) => report.removed += 1,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                // The deletion is postponed: the copy stays and is reported.
                report.deferred.push(format!("{name}: {error}"));
            }
        }
    }
    Ok(report)
}

/// Creates the daily copy of the day and rotates the older daily copies. The
/// rotation happens only after a successful copy: a failure keeps every copy.
pub fn run_daily_backup(conn: &Connection, dir: &Path, keep: usize, day: &str) -> Result<BackupEntry, BackupError> {
    let entry = run_daily_backup_copy(conn, dir, day)?;
    rotate_daily_copies_protected(dir, keep, &current_dataset_id(conn)?, Some(&entry.path))?;
    let size_after = check_readable_copy(&entry.path).map_err(|e| {
        BackupError(format!("Новая копия не подтверждена после ротации: {}", e.0))
    })?;
    Ok(BackupEntry { size: size_after.max(entry.size), ..entry })
}

/// Creates the daily copy of the day without touching the other copies. The
/// rotation is a separate step: it is made outside the lock of the working
/// database (F18).
///
/// A file of the same name that cannot be restored is not overwritten: the
/// reason is reported and the file stays as it is (F02).
pub fn run_daily_backup_copy(conn: &Connection, dir: &Path, day: &str) -> Result<BackupEntry, BackupError> {
    if !is_date_only(day) {
        return Err(BackupError(format!("Некорректная дата дневной копии: {day}")));
    }
    if !dir.is_dir() {
        return Err(BackupError("Папка резервных копий недоступна".into()));
    }
    let dataset_id = current_dataset_id(conn)?;
    let name = daily_file_name(day);
    let dest = dir.join(&name);
    if fs::symlink_metadata(&dest).is_ok() {
        let probe = probe_copy(&dest);
        if probe.dataset_id.as_deref() != Some(dataset_id.as_str()) {
            return Err(BackupError(format!(
                "Файл {name} занят другим файлом или копией другого набора; копия не записана"
            )));
        }
        if probe.validity != BackupValidity::Valid {
            let reason = probe.reason.unwrap_or_else(|| "копия не прошла проверку".into());
            return Err(BackupError(format!(
                "Файл {name} непригоден для восстановления ({reason}); копия не записана, файл сохранён"
            )));
        }
    }
    let tmp = write_verified_tmp(conn, &dest)?;
    let size = publish_replace(&tmp, &dest, Some(&dataset_id))?;
    Ok(BackupEntry {
        path: dest,
        kind: BackupKind::Daily,
        name,
        size,
        owned: true,
        validity: BackupValidity::Valid,
        reason: None,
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
    Ok(BackupEntry { path: dest, kind: BackupKind::Manual, name, size, owned: true, validity: BackupValidity::Valid, reason: None })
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
