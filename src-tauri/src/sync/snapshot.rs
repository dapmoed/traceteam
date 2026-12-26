//! The snapshot of the work set for reading and its check (T35, C6).
//!
//! The snapshot is one agreed set of data for the views that only read. It is
//! built from one consistent read transaction, so all the fields belong to
//! one revision. There are no paths, QR codes, tokens or pairing details in
//! it; the private notes stay in the work context of the owner.

use std::collections::HashSet;
use std::io::{Read, Write};

#[cfg(desktop)]
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::commands::dto::WorkspaceDto;
#[cfg(desktop)]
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

/// The placeholder that replaces the private text outside the owner's notes.
const HIDDEN: &str = "[скрыто]";

/// Whether the value contains a record of a private note of the owner.
fn value_has_private_scope(value: Option<&Value>) -> bool {
    match value {
        Some(Value::Object(map)) => {
            if map.get("scope").and_then(Value::as_str) == Some("employee_private") {
                return true;
            }
            map.values().any(|item| value_has_private_scope(Some(item)))
        }
        Some(Value::Array(items)) => items.iter().any(|item| value_has_private_scope(Some(item))),
        _ => false,
    }
}

/// The identifiers of the private notes: from the owner's notes and from the
/// events of the notes that have already been deleted.
fn private_note_ids(payload: &Value) -> HashSet<String> {
    let mut ids = HashSet::new();
    if let Some(notes) = payload.get("notes").and_then(Value::as_array) {
        for note in notes {
            if note.get("scope").and_then(Value::as_str) == Some("employee_private") {
                if let Some(id) = note.get("id").and_then(Value::as_str) {
                    ids.insert(id.to_string());
                }
            }
        }
    }
    if let Some(events) = payload.get("events").and_then(Value::as_array) {
        for event in events {
            if event.get("entityKind").and_then(Value::as_str) != Some("note") {
                continue;
            }
            let mentions_private = value_has_private_scope(event.get("before"))
                || value_has_private_scope(event.get("after"));
            if mentions_private {
                if let Some(id) = event.get("entityId").and_then(Value::as_str) {
                    ids.insert(id.to_string());
                }
            }
        }
    }
    ids
}

/// Collects the text of the private notes that must not appear outside the
/// owner's notes: the bodies of the current notes and of the events of the
/// private notes (including deleted ones).
fn collect_private_bodies(value: &Value, ids: &HashSet<String>, out: &mut Vec<String>) {
    fn push(out: &mut Vec<String>, text: &str) {
        if !text.is_empty() && !out.iter().any(|item| item == text) {
            out.push(text.to_string());
        }
    }
    fn bodies_of(value: &Value, out: &mut Vec<String>, push: fn(&mut Vec<String>, &str)) {
        match value {
            Value::Object(map) => {
                for (key, item) in map {
                    if key == "body" || key == "comment" {
                        if let Some(text) = item.as_str() {
                            push(out, text);
                        }
                    }
                    bodies_of(item, out, push);
                }
            }
            Value::Array(items) => items.iter().for_each(|item| bodies_of(item, out, push)),
            _ => {}
        }
    }
    if let Some(notes) = value.get("notes").and_then(Value::as_array) {
        for note in notes {
            if note.get("scope").and_then(Value::as_str) == Some("employee_private") {
                if let Some(body) = note.get("body").and_then(Value::as_str) {
                    push(out, body);
                }
            }
        }
    }
    if let Some(events) = value.get("events").and_then(Value::as_array) {
        for event in events {
            if event.get("entityKind").and_then(Value::as_str) != Some("note") {
                continue;
            }
            let id = event.get("entityId").and_then(Value::as_str).unwrap_or("");
            let known = ids.contains(id)
                || value_has_private_scope(event.get("before"))
                || value_has_private_scope(event.get("after"));
            if !known {
                continue;
            }
            bodies_of(event.get("before").unwrap_or(&Value::Null), out, push);
            bodies_of(event.get("after").unwrap_or(&Value::Null), out, push);
            if let Some(comment) = event.get("comment").and_then(Value::as_str) {
                push(out, comment);
            }
        }
    }
}

/// Replaces every body/comment of a private note event with the placeholder.
/// The identifiers, the type and the date of the event stay: the owner's
/// local history is not lost, only the text is hidden from the copy.
fn redact_private_event(value: &mut Value) {
    match value {
        Value::Object(map) => {
            for key in ["body", "comment"] {
                if let Some(entry) = map.get_mut(key) {
                    if entry.as_str().map(|text| !text.is_empty()).unwrap_or(false) {
                        *entry = Value::String(HIDDEN.to_string());
                    }
                }
            }
            for item in map.values_mut() {
                redact_private_event(item);
            }
        }
        Value::Array(items) => items.iter_mut().for_each(redact_private_event),
        _ => {}
    }
}

/// The fields whose text comes from a note. Only these fields are cleaned
/// with the text of the private notes: the working fields — the dates, the
/// identifiers, the statuses, the keys and the names — are never touched, even
/// when they repeat the text of a note (F05).
fn is_note_text_field(key: &str) -> bool {
    matches!(key, "body" | "comment")
}

fn hide_private_text(text: &str, bodies: &[String]) -> String {
    let mut out = text.to_string();
    for body in bodies {
        if body.is_empty() {
            continue;
        }
        // A short body is replaced only on an exact match, so ordinary words
        // of unrelated data are not damaged; a full phrase is replaced inside
        // a serialized value as well.
        if out == *body || (body.chars().count() >= 8 && out.contains(body.as_str())) {
            out = out.replace(body.as_str(), HIDDEN);
        }
    }
    out
}

/// Cleans the private text inside a value, including strings that hold
/// serialized JSON (for example the final snapshot of a meeting).
fn scrub_serialized_strings(value: &Value, bodies: &[String]) -> Value {
    match value {
        Value::String(text) => {
            // A serialized structure is cleaned inside; the plain text of a
            // working field is not touched (F05).
            let trimmed = text.trim();
            if trimmed.starts_with('{') || trimmed.starts_with('[') {
                if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                    let cleaned = scrub_serialized_strings(&parsed, bodies);
                    if cleaned != parsed {
                        return Value::String(
                            serde_json::to_string(&cleaned)
                                .unwrap_or_else(|_| text.clone()),
                        );
                    }
                }
            }
            Value::String(text.clone())
        }
        Value::Array(items) => Value::Array(
            items.iter().map(|item| scrub_serialized_strings(item, bodies)).collect(),
        ),
        Value::Object(map) => {
            let private_scope = map.get("scope").and_then(Value::as_str) == Some("employee_private");
            let mut out = Map::new();
            for (key, item) in map {
                if private_scope
                    && key == "body"
                    && item.as_str().map(|text| !text.is_empty()).unwrap_or(false)
                {
                    out.insert(key.clone(), Value::String(HIDDEN.to_string()));
                } else if is_note_text_field(key) {
                    // The text of a note is cleaned; the other fields are kept
                    // as they are (F05).
                    out.insert(key.clone(), scrub_note_text(item, bodies));
                } else {
                    out.insert(key.clone(), scrub_serialized_strings(item, bodies));
                }
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

/// Cleans one field of a note. The value may be a string or a serialized
/// structure with the text of the notes.
fn scrub_note_text(value: &Value, bodies: &[String]) -> Value {
    match value {
        Value::String(text) => {
            let trimmed = text.trim();
            if trimmed.starts_with('{') || trimmed.starts_with('[') {
                if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                    let cleaned = scrub_serialized_strings(&parsed, bodies);
                    if cleaned != parsed {
                        return Value::String(
                            serde_json::to_string(&cleaned)
                                .unwrap_or_else(|_| hide_private_text(text, bodies)),
                        );
                    }
                }
            }
            Value::String(hide_private_text(text, bodies))
        }
        other => scrub_serialized_strings(other, bodies),
    }
}

/// The allowed content of the snapshot from a serialized work set: one path
/// for the first and the following snapshots.
///
/// * trash tasks and their records are removed;
/// * the private notes of the owner stay in `notes` (the paired iPhone of the
///   owner shows them) and are not cut out by appearance of a row;
/// * the private text never reaches `events` (including the nested `before`/
///   `after` records and comments), serialized fields and other records;
/// * paths, QR codes and tokens are scrubbed.
///
/// The source workspace value is not changed.
pub fn read_only_payload_value(workspace: &Value) -> Value {
    let mut payload = strip_trash(workspace);
    let ids = private_note_ids(&payload);
    let mut bodies = Vec::new();
    collect_private_bodies(&payload, &ids, &mut bodies);

    // The events of the private notes keep the fact of the change, but the
    // private text in their bodies and comments is hidden.
    if let Some(events) = payload.get_mut("events").and_then(Value::as_array_mut) {
        for event in events {
            if event.get("entityKind").and_then(Value::as_str) != Some("note") {
                continue;
            }
            let id = event.get("entityId").and_then(Value::as_str).unwrap_or("").to_string();
            let mentions_private = ids.contains(&id)
                || value_has_private_scope(event.get("before"))
                || value_has_private_scope(event.get("after"));
            if !mentions_private {
                continue;
            }
            if let Some(map) = event.as_object_mut() {
                if let Some(comment) = map.get_mut("comment") {
                    if comment.as_str().map(|text| !text.is_empty()).unwrap_or(false) {
                        *comment = Value::String(HIDDEN.to_string());
                    }
                }
                for key in ["before", "after"] {
                    if let Some(part) = map.get_mut(key) {
                        redact_private_event(part);
                    }
                }
            }
        }
    }

    // Everything outside the owner's own notes is checked, including the
    // serialized values of the meetings.
    if let Value::Object(map) = &payload {
        let mut out = Map::new();
        for (key, value) in map {
            if key == "notes" {
                continue;
            }
            out.insert(key.clone(), scrub_serialized_strings(value, &bodies));
        }
        if let Some(notes) = map.get("notes").and_then(Value::as_array) {
            let cleaned = notes
                .iter()
                .map(|note| {
                    if note.get("scope").and_then(Value::as_str) == Some("employee_private") {
                        // The owner's current notes stay on the paired phone.
                        note.clone()
                    } else {
                        scrub_serialized_strings(note, &bodies)
                    }
                })
                .collect();
            out.insert("notes".to_string(), Value::Array(cleaned));
        }
        payload = Value::Object(out);
    }
    scrub(&payload)
}

/// Checks the working fields of the payload before the active version is
/// switched: the types, the dates and the agreement with the header of the
/// snapshot (F05). A snapshot that does not pass the check never replaces the
/// readable pair of the copy.
pub fn validate_payload_structure(
    payload: &Value,
    header: &SnapshotV1,
) -> Result<(), SnapshotError> {
    let mismatch = |what: &str| {
        SnapshotError::new(
            "SNAPSHOT_INVALID",
            format!("Снимок не согласован с рабочей моделью: {what}"),
        )
    };
    // Deserialize from a borrowed Value before changing the active pointer.
    let ws = WorkspaceDto::deserialize(payload).map_err(|e| mismatch(&e.to_string()))?;
    if ws.dataset_id != header.dataset_id || ws.generation_id != header.generation_id
        || ws.rev != header.rev || ws.rev < 0 || ws.schema_version != 1
        || ws.as_of_day != header.as_of_day || !crate::util::is_date_only(&ws.as_of_day)
    {
        return Err(mismatch("заголовок"));
    }
    if ws.calendar.weekly_minutes.len() != 7 || ws.settings.standard_workday_minutes <= 0
        || ws.employees.iter().any(|e| e.full_name.is_empty())
    {
        return Err(mismatch("настройки или сотрудники"));
    }
    if ws.tasks.iter().any(|t| t.id.is_empty() || t.title.is_empty() || !matches!(t.kind.as_str(), "atomic" | "composite"))
        || ws.atomics.iter().any(|t| !matches!(t.status.as_str(), "open" | "active" | "paused" | "closed"))
        || ws.notes.iter().any(|n| !matches!(n.scope.as_str(), "task" | "meeting" | "employee_private"))
        || ws.calendar.weekly_minutes.iter().any(|minutes| *minutes < 0)
    {
        return Err(mismatch("данные рабочего пространства"));
    }
    for cycle in ws.cycles {
        if cycle.sequence <= 0 || !crate::util::is_date_only(&cycle.opened_on)
            || cycle.closed_on.as_deref().is_some_and(|day| !crate::util::is_date_only(day))
        {
            return Err(mismatch("цикл работы"));
        }
        for period in cycle.periods {
            if period.id.is_empty() || period.work_days <= 0 || period.gap_before < 0
                || !crate::util::is_date_only(&period.start) || !crate::util::is_date_only(&period.end)
                || period.start > period.end
            {
                return Err(mismatch("период работы"));
            }
        }
    }
    for key in ["events", "meetings", "agendaItems", "deadlineChanges", "trashGroups",
                "frozenDays", "calendarImports", "scheduleConflicts"] {
        if !payload[key].as_array().is_some_and(|rows| rows.iter().all(Value::is_object)) {
            return Err(mismatch(key));
        }
    }
    Ok(())
}

/// The payload of the snapshot: one shared policy for the first and the
/// following snapshots (see [`read_only_payload_value`]).
pub fn read_only_payload(ws: &WorkspaceDto) -> Value {
    let value = serde_json::to_value(ws).unwrap_or(Value::Null);
    read_only_payload_value(&value)
}

/// Builds the snapshot from one consistent read transaction: all the fields
/// belong to the same revision. The working database exists only on the
/// desktop; the phone receives the already built snapshot.
#[cfg(desktop)]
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
    let snapshot = SnapshotV1 {
        schema_version: SNAPSHOT_SCHEMA_VERSION,
        server_id: server_id.to_string(),
        dataset_id: ws.dataset_id,
        generation_id: ws.generation_id,
        rev: ws.rev,
        created_at: created_at.to_string(),
        as_of_day: ws.as_of_day,
        payload,
    };
    // The working fields are checked before the snapshot leaves the desktop
    // (F05).
    validate_payload_structure(&snapshot.payload, &snapshot)
        .map_err(|e| SnapshotError::new("SNAPSHOT_INVALID", e.message))?;
    Ok(snapshot)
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
