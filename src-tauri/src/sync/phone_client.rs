//! Native client of the phone (C6, T06, T37, R13–R15, R25).
//!
//! The phone keeps the paired session (the token and the pinned identity of
//! the computer) in the OS secret storage, receives the manifest and the
//! snapshot from the computer, checks them against the known version, saves
//! the read-only copy atomically and remembers the moment of the successful
//! receipt. The one-time secret of the QR code is never stored.
//!
//! The copy is published as a versioned pair: both the snapshot and its
//! metadata are written and verified first, and only then the active pointer
//! is switched atomically. An interrupted publication leaves the previous
//! consistent pair in place. The previous pair of files without the pointer is
//! still readable and is upgraded on the next successful refresh (R15).
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, Weak};

use serde::{Deserialize, Serialize};

use crate::sync::discovery;
use crate::sync::identity::SecretStore;
use crate::sync::manifest::sha256_hex;
use crate::sync::pairing::{
    pair_device, DeviceSummary, PairedDevice, PairingPayload, PROTOCOL_VERSION,
};
use crate::sync::snapshot::{
    validate_payload_structure, validate_snapshot, SnapshotV1, TrustedSource,
};
use crate::sync::SyncError;

/// The prefix of the account of the paired session in the secret storage.
pub const PHONE_SESSION_ACCOUNT_PREFIX: &str = "phone-session";
/// The legacy file of the metadata of the last successful receipt.
pub const PHONE_META_FILE: &str = "phone-sync.json";
/// The pointer to the active versioned pair of the copy (R15).
pub const PHONE_ACTIVE_FILE: &str = "phone-active.json";
/// The folder of the versioned pairs of the copy (R15).
pub const PHONE_VERSIONS_DIR: &str = "phone-versions";
/// The wait for the announcement of the trusted computer when the stored
/// address stopped answering (R13). The responder may hold a repeated answer
/// for about a second, so one short interval is not enough.
pub const DISCOVERY_TIMEOUT_MS: u64 = 3_000;

/// The stored session of the paired phone. The token and the pin stay in the
/// OS secret storage: the interface never receives them.
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PhoneSession {
    pub server_id: String,
    pub server_name: String,
    pub host: String,
    pub port: u16,
    pub pin: String,
    pub device_id: String,
    pub paired_at: String,
    pub token: String,
}

impl fmt::Debug for PhoneSession {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PhoneSession")
            .field("server_id", &self.server_id)
            .field("server_name", &self.server_name)
            .field("host", &self.host)
            .field("port", &self.port)
            .field("device_id", &self.device_id)
            .field("paired_at", &self.paired_at)
            .finish()
    }
}

/// The result of the refresh of the copy by the phone. `changed` separates
/// the absence of changes (no body is downloaded and no file is rewritten)
/// from a new copy; the copy JSON is only returned when it really changed
/// (R25).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PhoneRefresh {
    pub changed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub copy_json: Option<String>,
    pub last_success_at: u64,
    pub rev: i64,
    pub generation_id: String,
    pub as_of_day: String,
}

/// The local metadata of the last successful receipt. The old files without
/// the checksum fields stay readable and are upgraded on the next refresh.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PhoneSyncMeta {
    pub last_success_at: u64,
    pub rev: i64,
    pub generation_id: String,
    pub as_of_day: String,
    pub server_name: String,
    #[serde(default)]
    pub server_id: String,
    #[serde(default)]
    pub dataset_id: String,
    /// The checksum of the raw bytes of the snapshot from the manifest.
    #[serde(default)]
    pub snapshot_sha256: String,
    /// The size of the raw bytes of the snapshot from the manifest.
    #[serde(default)]
    pub snapshot_size: u64,
    /// The checksum of the stored copy JSON (the local file).
    #[serde(default)]
    pub copy_sha256: String,
}

/// The active version pointer switched after both parts of a new copy are
/// written and verified (R15).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct ActivePointer {
    version: String,
    #[serde(default)]
    copy_sha256: String,
    #[serde(default)]
    meta_sha256: String,
    #[serde(default)]
    rev: i64,
    #[serde(default)]
    generation_id: String,
    #[serde(default)]
    as_of_day: String,
    #[serde(default)]
    last_success_at: u64,
    #[serde(default)]
    snapshot_sha256: String,
    #[serde(default)]
    snapshot_size: u64,
}

/// The injection point of the publication for the checks of R15: the
/// simulation of an input/output error at a defined step instead of changing
/// the access rights of the test folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PublishFault {
    AfterCopyFile,
    AfterMetaFile,
    BeforePointerRename,
}

thread_local! {
    static PUBLISH_FAULT: RefCell<Option<PublishFault>> = const { RefCell::new(None) };
}

thread_local! {
    /// The number of the checksums of the body of the copy in this thread (F20).
    static COPY_HASHES: Cell<u64> = const { Cell::new(0) };
    /// The number of the full parses of the body of the copy in this thread (F20).
    static COPY_PARSES: Cell<u64> = const { Cell::new(0) };
}

/// Counts the checksum of the body of the copy.
fn count_copy_hash(checksum: String) -> String {
    COPY_HASHES.with(|cell| cell.set(cell.get() + 1));
    checksum
}

/// The number of the checksums of the body of the copy in this thread (F20).
#[doc(hidden)]
pub fn copy_hash_count() -> u64 {
    COPY_HASHES.with(|cell| cell.get())
}

/// The number of the full parses of the body of the copy in this thread (F20).
#[doc(hidden)]
pub fn copy_parse_count() -> u64 {
    COPY_PARSES.with(|cell| cell.get())
}

/// Sets the counters of the body of the copy to zero (the checks of F20).
#[doc(hidden)]
pub fn reset_copy_counters() {
    COPY_HASHES.with(|cell| cell.set(0));
    COPY_PARSES.with(|cell| cell.set(0));
}

/// Sets (or clears) the publication fault of the current thread for the
/// checks of R15.
#[doc(hidden)]
pub fn set_publish_fault(fault: Option<PublishFault>) {
    PUBLISH_FAULT.with(|cell| *cell.borrow_mut() = fault);
}

fn publish_fault() -> Option<PublishFault> {
    PUBLISH_FAULT.with(|cell| *cell.borrow())
}

fn simulated_io_error(label: &str) -> SyncError {
    SyncError::new(
        "COPY_IO_FAILED",
        format!("Не удалось сохранить {label}: имитация ошибки записи"),
    )
}

/// The account of the phone session in the OS secret storage. It depends on
/// the application data directory, so isolated profiles keep separate entries.
pub fn session_account(app_data_dir: &Path) -> String {
    let absolute = std::fs::canonicalize(app_data_dir).unwrap_or_else(|_| app_data_dir.to_path_buf());
    let hash = sha256_hex(absolute.to_string_lossy().as_bytes());
    format!("{PHONE_SESSION_ACCOUNT_PREFIX}-{}", &hash[..32])
}

/// Saves the paired session into the OS secret storage.
pub fn save_session(
    store: &dyn SecretStore,
    app_data_dir: &Path,
    session: &PhoneSession,
) -> Result<(), SyncError> {
    let bytes = serde_json::to_vec(session)
        .map_err(|e| SyncError::new("PAIRING_STORE_FAILED", format!("Не удалось сохранить сопряжение: {e}")))?;
    store.set(&session_account(app_data_dir), &bytes)
}

/// Loads the paired session from the OS secret storage.
pub fn load_session(
    store: &dyn SecretStore,
    app_data_dir: &Path,
) -> Result<Option<PhoneSession>, SyncError> {
    let Some(bytes) = store.get(&session_account(app_data_dir))? else {
        return Ok(None);
    };
    serde_json::from_slice(&bytes).map(Some).map_err(|_| {
        SyncError::new(
            "PAIRING_SESSION_INVALID",
            "Сохранённые данные сопряжения повреждены, нужно сопряжение заново",
        )
    })
}

/// Removes the paired session from the secret storage.
pub fn clear_session(store: &dyn SecretStore, app_data_dir: &Path) -> Result<(), SyncError> {
    store.delete(&session_account(app_data_dir))
}

/// Pairs the phone with the computer by the QR code and stores the session in
/// the OS secret storage. The summary is returned to the interface without
/// the token.
pub fn pair_and_save(
    store: &dyn SecretStore,
    app_data_dir: &Path,
    qr: &str,
    expected_server_id: Option<&str>,
) -> Result<DeviceSummary, SyncError> {
    let paired = pair_device(qr, expected_server_id)?;
    let session = PhoneSession {
        server_id: paired.summary.server_id.clone(),
        server_name: paired.payload.server_name.clone(),
        host: paired.payload.host.clone(),
        port: paired.payload.port,
        pin: paired.payload.pin.clone(),
        device_id: paired.summary.device_id.clone(),
        paired_at: paired.summary.paired_at.clone(),
        token: paired.session_token().to_string(),
    };
    save_session(store, app_data_dir, &session).map_err(|e| {
        SyncError::new(
            "PAIRING_STORE_FAILED",
            format!("Не удалось сохранить данные сопряжения в системном хранилище: {}", e.message),
        )
    })?;
    Ok(paired.summary)
}

fn parent_of(path: &Path) -> &Path {
    path.parent().unwrap_or_else(|| Path::new("."))
}

fn pointer_path_for(path: &Path) -> PathBuf {
    parent_of(path).join(PHONE_ACTIVE_FILE)
}

fn versions_dir_for(path: &Path) -> PathBuf {
    parent_of(path).join(PHONE_VERSIONS_DIR)
}

fn version_paths_for(copy_path: &Path, version: &str) -> (PathBuf, PathBuf) {
    let dir = versions_dir_for(copy_path);
    (
        dir.join(format!("{version}.copy.json")),
        dir.join(format!("{version}.meta.json")),
    )
}

fn temp_path_for(path: &Path) -> PathBuf {
    let mut name = path
        .file_name()
        .map(|value| value.to_os_string())
        .unwrap_or_default();
    name.push(".tmp");
    path.with_file_name(name)
}

fn read_pointer_from(copy_path: &Path) -> Option<ActivePointer> {
    let text = std::fs::read_to_string(pointer_path_for(copy_path)).ok()?;
    let pointer: ActivePointer = serde_json::from_str(&text).ok()?;
    if pointer.version.is_empty()
        || !pointer
            .version
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return None;
    }
    Some(pointer)
}

fn read_pointer_in_dir(dir: &Path) -> Option<ActivePointer> {
    let text = std::fs::read_to_string(dir.join(PHONE_ACTIVE_FILE)).ok()?;
    let pointer: ActivePointer = serde_json::from_str(&text).ok()?;
    if pointer.version.is_empty()
        || !pointer
            .version
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return None;
    }
    Some(pointer)
}

fn read_pointer_meta_in_dir(dir: &Path, pointer: &ActivePointer) -> PhoneSyncMeta {
    let meta_file = dir
        .join(PHONE_VERSIONS_DIR)
        .join(format!("{}.meta.json", pointer.version));
    if let Ok(text) = std::fs::read_to_string(&meta_file) {
        let checksum_ok =
            pointer.meta_sha256.is_empty() || sha256_hex(text.as_bytes()) == pointer.meta_sha256;
        if checksum_ok {
            if let Ok(meta) = serde_json::from_str::<PhoneSyncMeta>(&text) {
                return meta;
            }
        }
    }
    // The pointer keeps the version information, so a damaged metadata file
    // does not hide the known generation and revision from the checks (R15).
    PhoneSyncMeta {
        last_success_at: pointer.last_success_at,
        rev: pointer.rev,
        generation_id: pointer.generation_id.clone(),
        as_of_day: pointer.as_of_day.clone(),
        server_name: String::new(),
        server_id: String::new(),
        dataset_id: String::new(),
        snapshot_sha256: pointer.snapshot_sha256.clone(),
        snapshot_size: pointer.snapshot_size,
        copy_sha256: pointer.copy_sha256.clone(),
    }
}

fn read_known_meta_in_dir(dir: &Path) -> Option<PhoneSyncMeta> {
    if !dir.join(PHONE_ACTIVE_FILE).exists() {
        return None;
    }
    let pointer = read_pointer_in_dir(dir)?;
    Some(read_pointer_meta_in_dir(dir, &pointer))
}

fn read_pointer_pair(copy_path: &Path) -> Option<(SnapshotV1, PhoneSyncMeta, String)> {
    let pointer = read_pointer_from(copy_path)?;
    let (copy_file, meta_file) = version_paths_for(copy_path, &pointer.version);
    let copy_bytes = std::fs::read(&copy_file).ok()?;
    let meta_text = std::fs::read_to_string(&meta_file).ok()?;
    let copy_sha = count_copy_hash(sha256_hex(&copy_bytes));
    if pointer.copy_sha256.is_empty() || pointer.copy_sha256 != copy_sha {
        return None;
    }
    if pointer.meta_sha256.is_empty() || sha256_hex(meta_text.as_bytes()) != pointer.meta_sha256 {
        return None;
    }
    let snapshot: SnapshotV1 = parse_copy_body(&copy_bytes)?;
    let meta: PhoneSyncMeta = serde_json::from_str(&meta_text).ok()?;
    if meta.rev != snapshot.rev
        || meta.generation_id != snapshot.generation_id
        || meta.as_of_day != snapshot.as_of_day
    {
        return None;
    }
    if !meta.server_id.is_empty() && meta.server_id != snapshot.server_id {
        return None;
    }
    if !meta.dataset_id.is_empty() && meta.dataset_id != snapshot.dataset_id {
        return None;
    }
    if meta.copy_sha256.is_empty() || meta.copy_sha256 != copy_sha {
        return None;
    }
    let copy_text = String::from_utf8(copy_bytes).ok()?;
    Some((snapshot, meta, copy_text))
}

/// The full parse of the body of the copy: it is counted for the checks of
/// F20.
fn parse_copy_body(copy_bytes: &[u8]) -> Option<SnapshotV1> {
    COPY_PARSES.with(|cell| cell.set(cell.get() + 1));
    serde_json::from_slice(copy_bytes).ok()
}

/// The paths of the files of the active versioned pair (for diagnostics and
/// the corruption checks of R15/R25).
pub fn active_version_paths(copy_path: &Path) -> Option<(PathBuf, PathBuf)> {
    let pointer = read_pointer_from(copy_path)?;
    Some(version_paths_for(copy_path, &pointer.version))
}

/// Reads the consistent pair of the snapshot and its metadata: the active
/// versioned pair when the pointer exists, otherwise the legacy pair of two
/// files written by the previous version (R15).
pub fn read_published_pair(
    copy_path: &Path,
    meta_path: &Path,
) -> Option<(SnapshotV1, PhoneSyncMeta, String)> {
    if pointer_path_for(copy_path).exists() {
        return read_pointer_pair(copy_path);
    }
    let copy_text = std::fs::read_to_string(copy_path).ok()?;
    let snapshot: SnapshotV1 = serde_json::from_str(&copy_text).ok()?;
    let meta_text = std::fs::read_to_string(meta_path).ok()?;
    let meta: PhoneSyncMeta = serde_json::from_str(&meta_text).ok()?;
    if meta.rev != snapshot.rev
        || meta.generation_id != snapshot.generation_id
        || meta.as_of_day != snapshot.as_of_day
    {
        return None;
    }
    if !meta.copy_sha256.is_empty() && meta.copy_sha256 != sha256_hex(copy_text.as_bytes()) {
        return None;
    }
    Some((snapshot, meta, copy_text))
}

/// Reads the stored copy of the phone. A missing or broken file is treated as
/// the absence of the copy: the next successful receipt replaces it.
pub fn read_copy_file(path: &Path) -> Option<SnapshotV1> {
    if pointer_path_for(path).exists() {
        return read_pointer_pair(path).map(|(snapshot, _, _)| snapshot);
    }
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

/// Reads the local metadata of the last successful receipt.
pub fn read_sync_meta(path: &Path) -> Option<PhoneSyncMeta> {
    let dir = parent_of(path);
    if dir.join(PHONE_ACTIVE_FILE).exists() {
        return read_known_meta_in_dir(dir);
    }
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

/// Reads the stored copy JSON for the interface (R25: the copy JSON is read
/// from the active version pair or the legacy file).
pub fn read_stored_copy_json(copy_path: &Path) -> Option<String> {
    if pointer_path_for(copy_path).exists() {
        return read_pointer_pair(copy_path).map(|(_, _, text)| text);
    }
    std::fs::read_to_string(copy_path).ok()
}

fn write_temp_durable(temp: &Path, bytes: &[u8]) -> Result<(), SyncError> {
    use std::io::Write;
    if let Some(parent) = temp.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| SyncError::new("COPY_FAILED", format!("Не удалось сохранить копию: {e}")))?;
    }
    let mut file = std::fs::File::create(temp)
        .map_err(|e| SyncError::new("COPY_FAILED", format!("Не удалось сохранить копию: {e}")))?;
    file.write_all(bytes)
        .map_err(|e| SyncError::new("COPY_FAILED", format!("Не удалось сохранить копию: {e}")))?;
    file.sync_all()
        .map_err(|e| SyncError::new("COPY_FAILED", format!("Не удалось сохранить копию: {e}")))?;
    Ok(())
}

fn write_atomic_durable(path: &Path, bytes: &[u8]) -> Result<(), SyncError> {
    let temp = temp_path_for(path);
    if let Err(error) = write_temp_durable(&temp, bytes) {
        let _ = std::fs::remove_file(&temp);
        return Err(error);
    }
    std::fs::rename(&temp, path).map_err(|e| {
        let _ = std::fs::remove_file(&temp);
        SyncError::new("COPY_FAILED", format!("Не удалось сохранить копию: {e}"))
    })?;
    if let Some(parent) = path.parent() {
        if let Ok(dir) = std::fs::File::open(parent) {
            let _ = dir.sync_all();
        }
    }
    Ok(())
}

fn prune_versions(dir: &Path, current: &str, previous: Option<&str>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let version = name
            .strip_suffix(".copy.json")
            .or_else(|| name.strip_suffix(".meta.json"));
        let Some(version) = version else { continue };
        if version == current || previous == Some(version) {
            continue;
        }
        let _ = std::fs::remove_file(entry.path());
    }
}

/// Publishes the snapshot and its metadata as a new version: both files are
/// written and verified first, then the active pointer is switched atomically
/// (R15). The previous version stays on disk; a failure at any step keeps the
/// pointer and the previous consistent pair intact.
pub fn publish_snapshot_version(
    copy_path: &Path,
    snapshot: &SnapshotV1,
    copy_json: &str,
    mut meta: PhoneSyncMeta,
) -> Result<PhoneSyncMeta, SyncError> {
    // The working fields of the new copy are checked before it is written: an
    // invalid snapshot does not replace the readable pair (F05).
    validate_payload_structure(&snapshot.payload, snapshot)
        .map_err(|e| SyncError::new("COPY_FAILED", e.message))?;
    let copy_bytes = copy_json.as_bytes();
    let copy_sha = sha256_hex(copy_bytes);
    meta.copy_sha256 = copy_sha.clone();
    meta.rev = snapshot.rev;
    meta.generation_id = snapshot.generation_id.clone();
    meta.as_of_day = snapshot.as_of_day.clone();
    if meta.dataset_id.is_empty() {
        meta.dataset_id = snapshot.dataset_id.clone();
    }
    if meta.server_id.is_empty() {
        meta.server_id = snapshot.server_id.clone();
    }
    let meta_json = serde_json::to_string(&meta)
        .map_err(|e| SyncError::new("COPY_FAILED", format!("Не удалось сохранить метаданные: {e}")))?;
    let meta_sha = sha256_hex(meta_json.as_bytes());
    let dir = versions_dir_for(copy_path);
    std::fs::create_dir_all(&dir)
        .map_err(|e| SyncError::new("COPY_FAILED", format!("Не удалось сохранить копию: {e}")))?;
    let previous_version = read_pointer_from(copy_path).map(|pointer| pointer.version);
    let version = uuid::Uuid::new_v4().simple().to_string();
    let (copy_file, meta_file) = version_paths_for(copy_path, &version);
    let cleanup_new = || {
        let _ = std::fs::remove_file(&copy_file);
        let _ = std::fs::remove_file(&meta_file);
        let _ = std::fs::remove_file(temp_path_for(&copy_file));
        let _ = std::fs::remove_file(temp_path_for(&meta_file));
    };

    if let Err(error) = write_atomic_durable(&copy_file, copy_bytes) {
        cleanup_new();
        return Err(error);
    }
    if publish_fault() == Some(PublishFault::AfterCopyFile) {
        cleanup_new();
        return Err(simulated_io_error("копию"));
    }
    if let Err(error) = write_atomic_durable(&meta_file, meta_json.as_bytes()) {
        cleanup_new();
        return Err(error);
    }
    if publish_fault() == Some(PublishFault::AfterMetaFile) {
        cleanup_new();
        return Err(simulated_io_error("метаданные"));
    }

    // Verify the prepared pair by reading it back before the switch.
    let verified = (|| -> Result<(), SyncError> {
        let stored_copy = std::fs::read(&copy_file)
            .map_err(|e| SyncError::new("COPY_FAILED", format!("Не удалось проверить копию: {e}")))?;
        let stored_meta = std::fs::read_to_string(&meta_file)
            .map_err(|e| SyncError::new("COPY_FAILED", format!("Не удалось проверить метаданные: {e}")))?;
        let parsed_snapshot: SnapshotV1 = serde_json::from_slice(&stored_copy)
            .map_err(|e| SyncError::new("COPY_FAILED", format!("Не удалось проверить копию: {e}")))?;
        let parsed_meta: PhoneSyncMeta = serde_json::from_str(&stored_meta)
            .map_err(|e| SyncError::new("COPY_FAILED", format!("Не удалось проверить метаданные: {e}")))?;
        if sha256_hex(&stored_copy) != copy_sha
            || parsed_meta.copy_sha256 != copy_sha
            || parsed_snapshot.payload != snapshot.payload
            || parsed_snapshot.dataset_id != snapshot.dataset_id
            || parsed_snapshot.schema_version != snapshot.schema_version
            || parsed_snapshot.server_id != snapshot.server_id
            || parsed_snapshot.rev != snapshot.rev
            || parsed_snapshot.generation_id != snapshot.generation_id
            || parsed_snapshot.as_of_day != snapshot.as_of_day
            || parsed_meta.rev != snapshot.rev
            || parsed_meta.generation_id != snapshot.generation_id
            || parsed_meta.as_of_day != snapshot.as_of_day
        {
            return Err(SyncError::new(
                "COPY_FAILED",
                "Подготовленная копия не прошла проверку",
            ));
        }
        Ok(())
    })();
    if let Err(error) = verified {
        cleanup_new();
        return Err(error);
    }

    let pointer = ActivePointer {
        version: version.clone(),
        copy_sha256: copy_sha,
        meta_sha256: meta_sha,
        rev: snapshot.rev,
        generation_id: snapshot.generation_id.clone(),
        as_of_day: snapshot.as_of_day.clone(),
        last_success_at: meta.last_success_at,
        snapshot_sha256: meta.snapshot_sha256.clone(),
        snapshot_size: meta.snapshot_size,
    };
    let pointer_json = serde_json::to_vec(&pointer)
        .map_err(|e| SyncError::new("COPY_FAILED", format!("Не удалось сохранить указатель копии: {e}")))?;
    let pointer_path = pointer_path_for(copy_path);
    let temp_pointer = temp_path_for(&pointer_path);
    if let Err(error) = write_temp_durable(&temp_pointer, &pointer_json) {
        cleanup_new();
        return Err(error);
    }
    if publish_fault() == Some(PublishFault::BeforePointerRename) {
        let _ = std::fs::remove_file(&temp_pointer);
        cleanup_new();
        return Err(simulated_io_error("указатель копии"));
    }
    if let Err(error) = std::fs::rename(&temp_pointer, &pointer_path) {
        let _ = std::fs::remove_file(&temp_pointer);
        cleanup_new();
        return Err(SyncError::new(
            "COPY_FAILED",
            format!("Не удалось переключить копию: {error}"),
        ));
    }
    if let Ok(dir_handle) = std::fs::File::open(parent_of(&pointer_path)) {
        let _ = dir_handle.sync_all();
    }
    prune_versions(&dir, &version, previous_version.as_deref());
    Ok(meta)
}

/// The identity of the local copy: the fields of the confirmed pair. The
/// metadata of a confirmed pair carries the fields of its body, so the poll
/// reads the identity without parsing the body of the copy (F20).
#[derive(Clone)]
struct LocalIdentity {
    server_id: String,
    dataset_id: String,
    rev: i64,
    generation_id: String,
    as_of_day: String,
}

impl LocalIdentity {
    fn of_meta(meta: &PhoneSyncMeta) -> Self {
        Self {
            server_id: meta.server_id.clone(),
            dataset_id: meta.dataset_id.clone(),
            rev: meta.rev,
            generation_id: meta.generation_id.clone(),
            as_of_day: meta.as_of_day.clone(),
        }
    }

    fn of_snapshot(snapshot: &SnapshotV1) -> Self {
        Self {
            server_id: snapshot.server_id.clone(),
            dataset_id: snapshot.dataset_id.clone(),
            rev: snapshot.rev,
            generation_id: snapshot.generation_id.clone(),
            as_of_day: snapshot.as_of_day.clone(),
        }
    }
}

/// The local state of the copy for the refresh: the known version, the
/// identity of the local copy and whether the active pair passed the
/// integrity check.
struct LocalState {
    identity: Option<LocalIdentity>,
    meta: Option<PhoneSyncMeta>,
    intact: bool,
}

pub fn copy_file_digest(path: &Path) -> std::io::Result<String> {
    use sha2::{Digest, Sha256};
    let mut file = std::fs::File::open(path)?;
    let mut hash = Sha256::new();
    std::io::copy(&mut file, &mut hash)?;
    Ok(hex::encode(hash.finalize()))
}

fn load_local_state(copy_path: &Path, meta_path: &Path) -> LocalState {
    let dir = parent_of(copy_path);
    if dir.join(PHONE_ACTIVE_FILE).exists() {
        // The confirmed pair of the copy and its metadata (F20): the metadata
        // is small and is checked first, the body of the copy is read once
        // and its checksum is counted once. The JSON of the body is not
        // parsed: the identity of the pair is in the metadata.
        let confirmed = read_pointer_from(copy_path).and_then(|pointer| {
            let (copy_file, meta_file) = version_paths_for(copy_path, &pointer.version);
            let meta_text = std::fs::read_to_string(&meta_file).ok()?;
            if pointer.meta_sha256.is_empty()
                || sha256_hex(meta_text.as_bytes()) != pointer.meta_sha256
            {
                return None;
            }
            let meta: PhoneSyncMeta = serde_json::from_str(&meta_text).ok()?;
            let copy_sha = count_copy_hash(copy_file_digest(&copy_file).ok()?);
            if pointer.copy_sha256.is_empty() || pointer.copy_sha256 != copy_sha {
                return None;
            }
            if meta.copy_sha256.is_empty() || meta.copy_sha256 != copy_sha {
                return None;
            }
            Some(meta)
        });
        if let Some(meta) = confirmed {
            let intact = !meta.snapshot_sha256.is_empty() && meta.snapshot_size > 0;
            return LocalState {
                identity: Some(LocalIdentity::of_meta(&meta)),
                meta: Some(meta),
                intact,
            };
        }
        // The active pair is damaged: the pointer keeps the known version so
        // the refresh repairs the copy and still respects the generation
        // confirmation.
        return LocalState {
            identity: None,
            meta: read_known_meta_in_dir(dir),
            intact: false,
        };
    }
    // The legacy pair of two files without the pointer: the body is read and
    // parsed, because the metadata of the old storage is not confirmed by any
    // checksum (R15).
    let copy_text = std::fs::read_to_string(copy_path).ok();
    let snapshot = copy_text.as_ref().and_then(|text| {
        COPY_PARSES.with(|cell| cell.set(cell.get() + 1));
        serde_json::from_str::<SnapshotV1>(text).ok()
    });
    let parsed_meta = std::fs::read_to_string(meta_path)
        .ok()
        .and_then(|text| serde_json::from_str::<PhoneSyncMeta>(&text).ok());
    let meta = if let Some(snapshot) = snapshot.as_ref() {
        let matching_meta = parsed_meta
            .as_ref()
            .filter(|meta| {
                meta.rev == snapshot.rev
                    && meta.generation_id == snapshot.generation_id
                    && meta.as_of_day == snapshot.as_of_day
            });
        Some(PhoneSyncMeta {
            last_success_at: matching_meta.map(|meta| meta.last_success_at).unwrap_or(0),
            rev: snapshot.rev,
            generation_id: snapshot.generation_id.clone(),
            as_of_day: snapshot.as_of_day.clone(),
            server_name: parsed_meta
                .as_ref()
                .map(|meta| meta.server_name.clone())
                .unwrap_or_default(),
            server_id: parsed_meta
                .as_ref()
                .map(|meta| meta.server_id.clone())
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| snapshot.server_id.clone()),
            dataset_id: snapshot.dataset_id.clone(),
            snapshot_sha256: String::new(),
            snapshot_size: 0,
            copy_sha256: String::new(),
        })
    } else {
        parsed_meta
    };
    LocalState {
        identity: snapshot.as_ref().map(LocalIdentity::of_snapshot),
        meta,
        intact: false,
    }
}

fn paired_device_of(session: &PhoneSession) -> PairedDevice {
    PairedDevice::from_stored(
        DeviceSummary {
            device_id: session.device_id.clone(),
            server_id: session.server_id.clone(),
            paired_at: session.paired_at.clone(),
        },
        PairingPayload {
            v: PROTOCOL_VERSION,
            host: session.host.clone(),
            port: session.port,
            server_id: session.server_id.clone(),
            server_name: session.server_name.clone(),
            pin: session.pin.clone(),
            secret: String::new(),
        },
        session.token.clone(),
    )
}

fn refresh_lock_for(copy_path: &Path) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<PathBuf, Weak<Mutex<()>>>>> = OnceLock::new();
    let dir = parent_of(copy_path);
    let key = std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    let locks = LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = locks.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(existing) = guard.get(&key).and_then(Weak::upgrade) {
        return existing;
    }
    let lock = Arc::new(Mutex::new(()));
    guard.insert(key, Arc::downgrade(&lock));
    lock
}

fn refresh_attempt(
    device: &PairedDevice,
    session: &PhoneSession,
    copy_path: &Path,
    meta_path: &Path,
    accept_generation: bool,
    now: u64,
) -> Result<PhoneRefresh, SyncError> {
    let local = load_local_state(copy_path, meta_path);
    // The copy of another computer (after a new pairing) does not gate the
    // new computer: the new trust is established by the pairing itself.
    let existing = local
        .identity
        .as_ref()
        .filter(|identity| identity.server_id == session.server_id);
    let known = local.meta.as_ref().filter(|meta| {
        if !meta.server_id.is_empty() {
            meta.server_id == session.server_id
        } else {
            existing
                .map(|identity| identity.server_id == session.server_id)
                .unwrap_or(true)
        }
    });
    let mut last_error: Option<SyncError> = None;
    for attempt in 0..2 {
        let manifest = device.manifest()?;
        if manifest.server_id != session.server_id {
            return Err(SyncError::new(
                "SERVER_MISMATCH",
                "Снимок получен от другого компьютера",
            ));
        }
        if let Some(identity) = existing {
            if manifest.dataset_id != identity.dataset_id {
                return Err(SyncError::new(
                    "SNAPSHOT_DATASET_MISMATCH",
                    "Снимок принадлежит другому набору данных",
                ));
            }
        }
        if let Some(meta) = known {
            if !meta.dataset_id.is_empty() && manifest.dataset_id != meta.dataset_id {
                return Err(SyncError::new(
                    "SNAPSHOT_DATASET_MISMATCH",
                    "Снимок принадлежит другому набору данных",
                ));
            }
            let generation_changed = manifest.generation_id != meta.generation_id;
            if generation_changed && !accept_generation {
                return Err(SyncError::new(
                    "SNAPSHOT_GENERATION_CHANGED",
                    "Поколение набора данных изменилось, нужно подтверждение",
                ));
            }
            if !generation_changed && manifest.rev < meta.rev {
                return Err(SyncError::new(
                    "SNAPSHOT_STALE_REVISION",
                    format!(
                        "Снимок старее известной ревизии: {} < {}",
                        manifest.rev, meta.rev
                    ),
                ));
            }
            let local_intact = local.intact
                && existing
                    .map(|identity| {
                        identity.rev == meta.rev
                            && identity.generation_id == meta.generation_id
                            && identity.as_of_day == meta.as_of_day
                            && identity.dataset_id == manifest.dataset_id
                    })
                    .unwrap_or(false);
            if !generation_changed
                && manifest.rev == meta.rev
                && manifest.generation_id == meta.generation_id
                && manifest.sha256 == meta.snapshot_sha256
                && manifest.size == meta.snapshot_size
                && local_intact
            {
                // The version and the checksum match the intact local copy:
                // no body is downloaded and no file is rewritten (R25).
                let _ = device.confirm(&manifest.generation_id, manifest.rev);
                return Ok(PhoneRefresh {
                    changed: false,
                    copy_json: None,
                    last_success_at: meta.last_success_at,
                    rev: meta.rev,
                    generation_id: meta.generation_id.clone(),
                    as_of_day: meta.as_of_day.clone(),
                });
            }
        }
        let trusted = TrustedSource {
            server_id: session.server_id.clone(),
            dataset_id: manifest.dataset_id.clone(),
            generation_id: manifest.generation_id.clone(),
            rev: match known {
                Some(meta) if meta.generation_id == manifest.generation_id => meta.rev,
                _ => 0,
            },
        };
        let bytes = match device.snapshot_of(&manifest) {
            Ok(bytes) => bytes,
            Err(error)
                if attempt == 0
                    && (error.code == "STALE_REVISION"
                        || error.code == "SNAPSHOT_VERSION_CHANGED") =>
            {
                // The version changed while the client was reading: the pair
                // of the manifest and the snapshot is requested again.
                last_error = Some(error);
                continue;
            }
            Err(error) => return Err(error),
        };
        let validated = validate_snapshot(&bytes, &manifest, &trusted)
            .map_err(|e| SyncError::new(&e.code, e.message))?;
        let snapshot = validated.snapshot;
        let copy_json = serde_json::to_string(&snapshot)
            .map_err(|e| SyncError::new("COPY_FAILED", format!("Не удалось сохранить копию: {e}")))?;
        let meta = PhoneSyncMeta {
            last_success_at: now,
            rev: snapshot.rev,
            generation_id: snapshot.generation_id.clone(),
            as_of_day: snapshot.as_of_day.clone(),
            server_name: session.server_name.clone(),
            server_id: session.server_id.clone(),
            dataset_id: snapshot.dataset_id.clone(),
            snapshot_sha256: manifest.sha256.clone(),
            snapshot_size: manifest.size,
            copy_sha256: String::new(),
        };
        let published_meta = publish_snapshot_version(copy_path, &snapshot, &copy_json, meta)?;
        // The confirmation is sent only after the copy is successfully
        // published on the phone (R14). A lost confirmation is retried on the
        // next poll; the saved copy stays valid.
        let _ = device.confirm(&manifest.generation_id, manifest.rev);
        return Ok(PhoneRefresh {
            changed: true,
            copy_json: Some(copy_json),
            last_success_at: published_meta.last_success_at,
            rev: snapshot.rev,
            generation_id: snapshot.generation_id,
            as_of_day: snapshot.as_of_day,
        });
    }
    Err(last_error.unwrap_or_else(|| SyncError::new("HTTP_ERROR", "Не удалось получить снимок")))
}

fn refresh_session(
    store: Option<&dyn SecretStore>,
    app_data_dir: Option<&Path>,
    session: &PhoneSession,
    copy_path: &Path,
    meta_path: &Path,
    accept_generation: bool,
    now: u64,
) -> Result<PhoneRefresh, SyncError> {
    let base = paired_device_of(session);
    match refresh_attempt(
        &base,
        session,
        copy_path,
        meta_path,
        accept_generation,
        now,
    ) {
        Ok(refresh) => Ok(refresh),
        Err(error) if error.code == "NETWORK_ERROR" => {
            // The address in the local network may change after a restart of
            // the computer (R13). Find the same computer by the announcement
            // of the service and verify its trusted identity before the new
            // address replaces the stored one.
            let Some(service) = discovery::find_service(&session.server_id, DISCOVERY_TIMEOUT_MS)
            else {
                return Err(error);
            };
            if service.host == session.host && service.port == session.port {
                return Err(error);
            }
            let moved = base.at_address(service.host.clone(), service.port);
            let refresh = refresh_attempt(
                &moved,
                session,
                copy_path,
                meta_path,
                accept_generation,
                now,
            )?;
            if let (Some(store), Some(app_data_dir)) = (store, app_data_dir) {
                let mut updated = session.clone();
                updated.host = service.host;
                updated.port = service.port;
                let _ = save_session(store, app_data_dir, &updated);
            }
            Ok(refresh)
        }
        Err(error) => Err(error),
    }
}

/// Receives the current snapshot of the paired computer and publishes the
/// read-only copy atomically. The previous copy survives a network failure,
/// a broken transfer or a refused check. A change of the generation needs the
/// explicit confirmation of the user (`accept_generation`). An unchanged
/// version is verified locally without downloading the body or rewriting the
/// copy (R25).
pub fn refresh_copy_with_session(
    session: &PhoneSession,
    copy_path: &Path,
    meta_path: &Path,
    accept_generation: bool,
    now: u64,
) -> Result<PhoneRefresh, SyncError> {
    let lock = refresh_lock_for(copy_path);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    refresh_session(
        None,
        None,
        session,
        copy_path,
        meta_path,
        accept_generation,
        now,
    )
}

/// Receives the copy with the stored session of the phone.
pub fn refresh_copy(
    store: &dyn SecretStore,
    app_data_dir: &Path,
    copy_path: &Path,
    meta_path: &Path,
    accept_generation: bool,
    now: u64,
) -> Result<PhoneRefresh, SyncError> {
    let lock = refresh_lock_for(copy_path);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let session = load_session(store, app_data_dir)?.ok_or_else(|| {
        SyncError::new("NOT_PAIRED", "Телефон не сопряжён с компьютером")
    })?;
    refresh_session(
        Some(store),
        Some(app_data_dir),
        &session,
        copy_path,
        meta_path,
        accept_generation,
        now,
    )
}
