//! The snapshot of the work set for reading and its check (T35, C6).
//!
//! The snapshot is one agreed set of data for the views that only read. It is
//! built from one consistent read transaction, so all the fields belong to
//! one revision. There are no paths, QR codes, tokens or pairing details in
//! it; the private notes stay in the work context of the owner.

use std::io::{Read, Write};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::commands::dto::WorkspaceDto;
use crate::db::workspace::read_workspace;
use crate::sync::manifest::{sha256_hex, ManifestV1};

/// The version of the format of the snapshot.
pub const SNAPSHOT_SCHEMA_VERSION: u8 = 1;
/// The limit of the unpacked snapshot: 32 MiB.
pub const MAX_UNPACKED_BYTES: usize = 32 * 1024 * 1024;
/// The size from which the snapshot is compressed.
pub const COMPRESSION_THRESHOLD: usize = 64 * 1024;

/// The error of the snapshot.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SnapshotError {
    pub code: String,
    pub message: String,
}

impl SnapshotError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self { code: code.to_string(), message: message.into() }
    }
}

impl std::fmt::Display for SnapshotError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

impl std::error::Error for SnapshotError {}

/// The snapshot of the work set.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotV1 {
    pub schema_version: u8,
    pub server_id: String,
    pub dataset_id: String,
    pub generation_id: String,
    pub rev: i64,
    pub created_at: String,
    pub as_of_day: String,
    pub payload: Value,
}

/// The source that is trusted by the receiver.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrustedSource {
    pub server_id: String,
    pub dataset_id: String,
    pub generation_id: String,
    pub rev: i64,
}

/// The snapshot that passed the check.
#[derive(Debug, Clone)]
pub struct ValidatedSnapshot {
    pub snapshot: SnapshotV1,
    pub manifest: ManifestV1,
    /// The transmitted bytes were compressed.
    pub compressed: bool,
}

/// Removes the trash tasks and every record that belongs to them (C6: no
/// trash in the snapshot).
pub fn strip_trash(workspace: &Value) -> Value {
    let mut copy = workspace.clone();
    let mut trash_ids: Vec<String> = Vec::new();
    if let Some(tasks) = copy.get_mut("tasks").and_then(Value::as_array_mut) {
        tasks.retain(|t| {
            let trashed = t.get("trashGroupId").map(|v| !v.is_null()).unwrap_or(false);
            if trashed {
                if let Some(id) = t.get("id").and_then(Value::as_str) {
                    trash_ids.push(id.to_string());
                }
            }
            !trashed
        });
    }
    let is_trash = |value: &Value, field: &str| -> bool {
        value
            .get(field)
            .and_then(Value::as_str)
            .map(|id| trash_ids.iter().any(|trash| trash == id))
            .unwrap_or(false)
    };
    for key in [
        "atomics",
        "composites",
        "baselinePeriods",
        "cycles",
        "events",
        "notes",
        "meetings",
        "agendaItems",
        "deadlineChanges",
        "frozenDays",
    ] {
        if let Some(items) = copy.get_mut(key).and_then(Value::as_array_mut) {
            items.retain(|item| {
                let belongs = is_trash(item, "taskId")
                    || is_trash(item, "entityId")
                    || is_trash(item, "subjectId")
                    || is_trash(item, "rootId");
                !belongs
            });
        }
    }
    if let Some(deps) = copy.get_mut("dependencies").and_then(Value::as_array_mut) {
        deps.retain(|d| !is_trash(d, "predecessorId") && !is_trash(d, "successorId"));
    }
    if let Some(groups) = copy.get_mut("trashGroups").and_then(Value::as_array_mut) {
        groups.clear();
    }
    copy
}

/// Whether the text looks like a path, a QR code or a secret (C6: no paths,
/// QR codes and tokens in the snapshot).
pub fn is_secret_like(text: &str) -> bool {
    let lower = text.to_lowercase();
    text.starts_with("traceteam-pair-v1:")
        || text.starts_with("traceteam_tok_")
        || text.starts_with("traceteam-secret-")
        || text.starts_with("sk-")
        || lower.contains("/users/")
        || lower.contains("/home/")
        || lower.starts_with("c:\\")
        || lower.starts_with("file://")
}

/// Removes the paths, the QR codes and the tokens from the value, including
/// the nested history.
pub fn scrub(value: &Value) -> Value {
    match value {
        Value::String(text) => {
            if is_secret_like(text) {
                Value::String("[скрыто]".to_string())
            } else {
                value.clone()
            }
        }
        Value::Array(items) => Value::Array(items.iter().map(scrub).collect()),
        Value::Object(map) => {
            let mut out = serde_json::Map::new();
            for (key, item) in map {
                out.insert(key.clone(), scrub(item));
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

/// The payload of the snapshot: the work set without the trash and without the
/// private notes of the employees. The private notes stay in the work context
/// of the owner.
pub fn read_only_payload(ws: &WorkspaceDto) -> Value {
    let value = serde_json::to_value(ws).unwrap_or(Value::Null);
    let mut payload = strip_trash(&value);
    if let Some(notes) = payload.get_mut("notes").and_then(Value::as_array_mut) {
        notes.retain(|note| note.get("scope").and_then(Value::as_str) != Some("employee_private"));
    }
    scrub(&payload)
}

/// Builds the snapshot from one consistent read transaction: all the fields
/// belong to the same revision.
pub fn build_snapshot(
    conn: &Connection,
    server_id: &str,
    created_at: &str,
) -> Result<SnapshotV1, SnapshotError> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| SnapshotError::new("SNAPSHOT_READ_FAILED", format!("Не удалось прочитать данные: {e}")))?;
    let ws = read_workspace(&tx)
        .map_err(|e| SnapshotError::new("SNAPSHOT_READ_FAILED", format!("Не удалось прочитать данные: {}", e.message)))?;
    let payload = read_only_payload(&ws);
    Ok(SnapshotV1 {
        schema_version: SNAPSHOT_SCHEMA_VERSION,
        server_id: server_id.to_string(),
        dataset_id: ws.dataset_id,
        generation_id: ws.generation_id,
        rev: ws.rev,
        created_at: created_at.to_string(),
        as_of_day: ws.as_of_day,
        payload,
    })
}

/// The manifest of the transmitted bytes.
pub fn manifest_of(snapshot: &SnapshotV1, bytes: &[u8]) -> ManifestV1 {
    ManifestV1 {
        schema_version: crate::sync::manifest::MANIFEST_SCHEMA_VERSION,
        server_id: snapshot.server_id.clone(),
        dataset_id: snapshot.dataset_id.clone(),
        generation_id: snapshot.generation_id.clone(),
        rev: snapshot.rev,
        created_at: snapshot.created_at.clone(),
        size: bytes.len() as u64,
        sha256: sha256_hex(bytes),
    }
}

/// Prepares the bytes of the snapshot. The compression is used only when it
/// makes the transmission smaller.
pub fn encode_snapshot(snapshot: &SnapshotV1) -> Result<Vec<u8>, SnapshotError> {
    let json = serde_json::to_vec(snapshot)
        .map_err(|e| SnapshotError::new("SNAPSHOT_ENCODE_FAILED", format!("Не удалось подготовить снимок: {e}")))?;
    if json.len() < COMPRESSION_THRESHOLD {
        return Ok(json);
    }
    let mut encoder =
        flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    encoder
        .write_all(&json)
        .and_then(|_| encoder.finish())
        .map(|compressed| {
            if compressed.len() < json.len() {
                compressed
            } else {
                json
            }
        })
        .map_err(|e| SnapshotError::new("SNAPSHOT_ENCODE_FAILED", format!("Не удалось сжать снимок: {e}")))
}

/// Reads the snapshot from the transmitted bytes. The unpacked size is
/// limited: a stream that expands beyond the limit is refused.
pub fn decode_snapshot(bytes: &[u8]) -> Result<SnapshotV1, SnapshotError> {
    let json = if bytes.len() >= 2 && bytes[0] == 0x1f && bytes[1] == 0x8b {
        let mut decoder = flate2::read::GzDecoder::new(bytes);
        let mut unpacked = Vec::new();
        let mut limited = decoder.by_ref().take((MAX_UNPACKED_BYTES + 1) as u64);
        limited
            .read_to_end(&mut unpacked)
            .map_err(|e| SnapshotError::new("SNAPSHOT_DECODE_FAILED", format!("Не удалось распаковать снимок: {e}")))?;
        if unpacked.len() > MAX_UNPACKED_BYTES {
            return Err(SnapshotError::new(
                "SNAPSHOT_TOO_LARGE",
                "Распакованный снимок больше допустимого размера",
            ));
        }
        unpacked
    } else {
        bytes.to_vec()
    };
    serde_json::from_slice(&json)
        .map_err(|e| SnapshotError::new("SNAPSHOT_INVALID", format!("Некорректный снимок: {e}")))
}

/// Checks the snapshot against the manifest and the trusted source. An old
/// revision, an unknown version, a broken stream and a changed generation are
/// refused.
pub fn validate_snapshot(
    bytes: &[u8],
    manifest: &ManifestV1,
    trusted: &TrustedSource,
) -> Result<ValidatedSnapshot, SnapshotError> {
    if bytes.len() as u64 != manifest.size {
        return Err(SnapshotError::new(
            "SNAPSHOT_SIZE_MISMATCH",
            "Размер снимка не совпадает с манифестом: поток оборван",
        ));
    }
    if sha256_hex(bytes) != manifest.sha256 {
        return Err(SnapshotError::new(
            "SNAPSHOT_CHECKSUM_MISMATCH",
            "Контрольная сумма снимка не совпадает с манифестом",
        ));
    }
    let compressed = bytes.len() >= 2 && bytes[0] == 0x1f && bytes[1] == 0x8b;
    let snapshot = decode_snapshot(bytes)?;
    if snapshot.schema_version != SNAPSHOT_SCHEMA_VERSION {
        return Err(SnapshotError::new(
            "SNAPSHOT_UNSUPPORTED_VERSION",
            format!("Неизвестная версия снимка: {}", snapshot.schema_version),
        ));
    }
    if snapshot.server_id != trusted.server_id {
        return Err(SnapshotError::new(
            "SNAPSHOT_UNTRUSTED_SERVER",
            "Снимок получен от другого сервера",
        ));
    }
    if snapshot.dataset_id != trusted.dataset_id {
        return Err(SnapshotError::new(
            "SNAPSHOT_DATASET_MISMATCH",
            "Снимок принадлежит другому набору данных",
        ));
    }
    if snapshot.generation_id != trusted.generation_id {
        // The generation changes after a restore: the receiver confirms it.
        return Err(SnapshotError::new(
            "SNAPSHOT_GENERATION_CHANGED",
            "Поколение набора данных изменилось, нужно подтверждение",
        ));
    }
    if snapshot.rev < trusted.rev {
        return Err(SnapshotError::new(
            "SNAPSHOT_STALE_REVISION",
            format!("Снимок старее известной ревизии: {} < {}", snapshot.rev, trusted.rev),
        ));
    }
    Ok(ValidatedSnapshot { snapshot, manifest: manifest.clone(), compressed })
}
