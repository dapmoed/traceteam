//! Native client of the phone (C6, T06, T37, review #06).
//!
//! The phone keeps the paired session (the token and the pinned identity of
//! the computer) in the OS secret storage, receives the manifest and the
//! snapshot from the computer, checks them against the known version, replaces
//! the read-only copy atomically and remembers the moment of the successful
//! receipt. The one-time secret of the QR code is never stored.
use std::fmt;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::sync::identity::SecretStore;
use crate::sync::manifest::sha256_hex;
use crate::sync::pairing::{
    pair_device, DeviceSummary, PairedDevice, PairingPayload, PROTOCOL_VERSION,
};
use crate::sync::snapshot::{validate_snapshot, SnapshotV1, TrustedSource};
use crate::sync::SyncError;

/// The prefix of the account of the paired session in the secret storage.
pub const PHONE_SESSION_ACCOUNT_PREFIX: &str = "phone-session";
/// The file of the moment of the last successful receipt of the copy.
pub const PHONE_META_FILE: &str = "phone-sync.json";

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

/// The result of the successful receipt of the copy by the phone.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PhoneRefresh {
    pub copy_json: String,
    pub last_success_at: u64,
    pub rev: i64,
    pub generation_id: String,
    pub as_of_day: String,
}

/// The local metadata of the last successful receipt of the copy.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PhoneSyncMeta {
    pub last_success_at: u64,
    pub rev: i64,
    pub generation_id: String,
    pub as_of_day: String,
    pub server_name: String,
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

/// Reads the stored copy of the phone. A missing or broken file is treated as
/// the absence of the copy: the next successful receipt replaces it.
pub fn read_copy_file(path: &Path) -> Option<SnapshotV1> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

/// Reads the local metadata of the last successful receipt.
pub fn read_sync_meta(path: &Path) -> Option<PhoneSyncMeta> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

fn write_atomic(path: &Path, text: &str, code: &str, label: &str) -> Result<(), SyncError> {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let temp = path.with_extension("tmp");
    std::fs::write(&temp, text)
        .map_err(|e| SyncError::new(code, format!("Не удалось сохранить {label}: {e}")))?;
    std::fs::rename(&temp, path).map_err(|e| {
        let _ = std::fs::remove_file(&temp);
        SyncError::new(code, format!("Не удалось сохранить {label}: {e}"))
    })
}

/// Receives the current snapshot of the paired computer and atomically
/// replaces the read-only copy. The previous copy survives a network failure,
/// a broken transfer or a refused check. A change of the generation needs the
/// explicit confirmation of the user (`accept_generation`).
pub fn refresh_copy_with_session(
    session: &PhoneSession,
    copy_path: &Path,
    meta_path: &Path,
    accept_generation: bool,
    now: u64,
) -> Result<PhoneRefresh, SyncError> {
    let paired = PairedDevice::from_stored(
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
    );
    let existing = read_copy_file(copy_path);
    let mut last_error: Option<SyncError> = None;
    for attempt in 0..2 {
        let manifest = paired.manifest()?;
        if manifest.server_id != session.server_id {
            return Err(SyncError::new(
                "SERVER_MISMATCH",
                "Снимок получен от другого компьютера",
            ));
        }
        if let Some(existing) = existing.as_ref() {
            if manifest.dataset_id != existing.dataset_id {
                return Err(SyncError::new(
                    "SNAPSHOT_DATASET_MISMATCH",
                    "Снимок принадлежит другому набору данных",
                ));
            }
            let generation_changed = manifest.generation_id != existing.generation_id;
            if generation_changed && !accept_generation {
                return Err(SyncError::new(
                    "SNAPSHOT_GENERATION_CHANGED",
                    "Поколение набора данных изменилось, нужно подтверждение",
                ));
            }
            if !generation_changed && manifest.rev < existing.rev {
                return Err(SyncError::new(
                    "SNAPSHOT_STALE_REVISION",
                    format!(
                        "Снимок старее известной ревизии: {} < {}",
                        manifest.rev, existing.rev
                    ),
                ));
            }
        }
        let trusted = TrustedSource {
            server_id: session.server_id.clone(),
            dataset_id: manifest.dataset_id.clone(),
            generation_id: manifest.generation_id.clone(),
            rev: match existing.as_ref() {
                Some(existing) if existing.generation_id == manifest.generation_id => existing.rev,
                _ => 0,
            },
        };
        let bytes = match paired.snapshot_of(&manifest) {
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
        write_atomic(copy_path, &copy_json, "COPY_FAILED", "копию")?;
        let meta = PhoneSyncMeta {
            last_success_at: now,
            rev: snapshot.rev,
            generation_id: snapshot.generation_id.clone(),
            as_of_day: snapshot.as_of_day.clone(),
            server_name: session.server_name.clone(),
        };
        let meta_json = serde_json::to_string(&meta)
            .map_err(|e| SyncError::new("COPY_FAILED", format!("Не удалось сохранить метаданные: {e}")))?;
        write_atomic(meta_path, &meta_json, "COPY_FAILED", "метаданные")?;
        return Ok(PhoneRefresh {
            copy_json,
            last_success_at: now,
            rev: snapshot.rev,
            generation_id: snapshot.generation_id,
            as_of_day: snapshot.as_of_day,
        });
    }
    Err(last_error.unwrap_or_else(|| SyncError::new("HTTP_ERROR", "Не удалось получить снимок")))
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
    let session = load_session(store, app_data_dir)?.ok_or_else(|| {
        SyncError::new("NOT_PAIRED", "Телефон не сопряжён с компьютером")
    })?;
    refresh_copy_with_session(&session, copy_path, meta_path, accept_generation, now)
}
