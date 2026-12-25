//! The paired devices and their storage (C6, T36).
//!
//! The desktop keeps the paired devices in the system storage of the
//! application: only the hash of the token is kept, the token itself stays on
//! the device. The revocation forbids any further request at once.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::sync::pairing::SyncError;

/// One paired device as it is stored.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoredDevice {
    pub device_id: String,
    /// The hash of the token: the token itself never leaves the phone.
    pub token_hash: String,
    pub paired_at: String,
    #[serde(default)]
    pub revoked: bool,
    #[serde(default)]
    pub name: Option<String>,
    /// The moment of the last authenticated data request of the device
    /// (manifest or snapshot). It is not proof that the phone saved the copy.
    #[serde(default)]
    pub last_request_at: Option<u64>,
    /// The version that the device confirmed after a successful publication.
    #[serde(default)]
    pub confirmed_rev: Option<i64>,
    #[serde(default)]
    pub confirmed_generation_id: Option<String>,
    #[serde(default)]
    pub confirmed_at: Option<u64>,
}

/// The file of the paired devices.
pub fn device_store_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("paired-devices.json")
}

/// Reads the paired devices. A broken file is treated as an empty list: the
/// user pairs the devices again.
pub fn load_devices(path: Option<&Path>) -> Vec<StoredDevice> {
    let Some(path) = path else { return Vec::new() };
    let Ok(text) = std::fs::read_to_string(path) else { return Vec::new() };
    serde_json::from_str(&text).unwrap_or_default()
}

/// Writes the paired devices atomically: the temporary file is renamed only
/// after a successful write.
pub fn save_devices(path: Option<&Path>, devices: &[StoredDevice]) -> Result<(), SyncError> {
    let Some(path) = path else { return Ok(()) };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let text = serde_json::to_string_pretty(devices)
        .map_err(|e| SyncError::new("DEVICE_STORE_FAILED", format!("Не удалось сохранить устройства: {e}")))?;
    let temp = path.with_extension("tmp");
    std::fs::write(&temp, text)
        .map_err(|e| SyncError::new("DEVICE_STORE_FAILED", format!("Не удалось сохранить устройства: {e}")))?;
    std::fs::rename(&temp, path)
        .map_err(|e| {
            let _ = std::fs::remove_file(&temp);
            SyncError::new("DEVICE_STORE_FAILED", format!("Не удалось сохранить устройства: {e}"))
        })
}

/// Whether the device may still ask for the data.
pub fn device_allowed(devices: &[StoredDevice], token_hash: &str) -> bool {
    devices
        .iter()
        .any(|device| !device.revoked && device.token_hash == token_hash)
}

/// The diagnostic code of the refusal of a device.
pub fn refusal_code(devices: &[StoredDevice], token_hash: &str) -> Option<&'static str> {
    let found = devices.iter().find(|device| device.token_hash == token_hash);
    match found {
        None => Some("UNAUTHENTICATED"),
        Some(device) if device.revoked => Some("DEVICE_REVOKED"),
        Some(_) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn device(id: &str, revoked: bool) -> StoredDevice {
        StoredDevice {
            device_id: id.to_string(),
            token_hash: format!("hash-{id}"),
            paired_at: "2026-12-09T10:00:00Z".to_string(),
            revoked,
            name: None,
            last_request_at: None,
            confirmed_rev: None,
            confirmed_generation_id: None,
            confirmed_at: None,
        }
    }

    #[test]
    fn t36_the_revoked_device_is_refused_and_the_others_are_not() {
        let devices = vec![device("a", false), device("b", true)];
        assert!(device_allowed(&devices, "hash-a"));
        assert!(!device_allowed(&devices, "hash-b"));
        assert_eq!(refusal_code(&devices, "hash-a"), None);
        assert_eq!(refusal_code(&devices, "hash-b"), Some("DEVICE_REVOKED"));
        assert_eq!(refusal_code(&devices, "hash-c"), Some("UNAUTHENTICATED"));
    }
}
