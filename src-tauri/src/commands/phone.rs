//! The commands of the phone (C6, T37).
//!
//! The phone only reads. The allowed commands are: reading the stored copy,
//! replacing it with a validated snapshot, the local configuration of the
//! device and the management of the pairing. There is no command of a work
//! mutation: the copy of the work set is replaced, never edited.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::commands::dto::AppErrorDto;
use crate::sync::manifest::ManifestV1;
use crate::sync::snapshot::{validate_snapshot, TrustedSource, ValidatedSnapshot};

/// The commands that the phone is allowed to call.
pub const ALLOWED_PHONE_COMMANDS: &[&str] = &[
    "phone_read_copy",
    "phone_publish_copy",
    "phone_clear_copy",
    "phone_get_config",
    "phone_set_config",
    "phone_pair",
    "phone_list_devices",
    "phone_revoke_device",
];

/// The local copy of the phone: the file of the work set and the file of the
/// local configuration.
pub struct PhoneState {
    pub copy_path: PathBuf,
    pub config_path: PathBuf,
    pub config: Mutex<PhoneConfig>,
}

/// The local configuration of the phone.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PhoneConfig {
    /// The representation of the plan that is opened by default.
    pub view: String,
    /// The employee that is selected in the plan.
    pub employee_id: Option<String>,
    /// The day that is shown in the plan.
    pub day: Option<String>,
    pub theme: String,
}

impl Default for PhoneConfig {
    fn default() -> Self {
        Self {
            view: "twoMonths".to_string(),
            employee_id: None,
            day: None,
            theme: "system".to_string(),
        }
    }
}

fn err(code: &str, message: String) -> AppErrorDto {
    AppErrorDto { code: code.to_string(), message, field: None, retryable: false }
}

/// The file of the copy of the phone.
pub fn copy_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("phone-copy.json")
}

/// The file of the local configuration of the phone.
pub fn config_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("phone-config.json")
}

/// Writes the file atomically: the temporary name is renamed only after the
/// successful write, so the previous copy stays in place after a failure.
pub fn write_atomic(path: &Path, text: &str) -> Result<(), AppErrorDto> {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let temp = path.with_extension("tmp");
    std::fs::write(&temp, text).map_err(|e| err("COPY_FAILED", format!("Не удалось сохранить копию: {e}")))?;
    std::fs::rename(&temp, path).map_err(|e| {
        let _ = std::fs::remove_file(&temp);
        err("COPY_FAILED", format!("Не удалось сохранить копию: {e}"))
    })
}

/// Reads the stored copy of the phone.
#[tauri::command]
pub fn phone_read_copy(state: tauri::State<'_, PhoneState>) -> Result<Option<String>, AppErrorDto> {
    let Ok(text) = std::fs::read_to_string(&state.copy_path) else {
        return Ok(None);
    };
    Ok(Some(text))
}

/// Publishes the validated copy of the phone. The copy of the work set is
/// replaced as a whole; the previous copy survives a failed check.
#[tauri::command]
pub fn phone_publish_copy(
    state: tauri::State<'_, PhoneState>,
    bytes: Vec<u8>,
    manifest: ManifestV1,
    server_id: String,
    dataset_id: String,
    generation_id: String,
    rev: i64,
) -> Result<String, AppErrorDto> {
    let trusted = TrustedSource {
        server_id,
        dataset_id,
        generation_id,
        rev,
    };
    let validated: ValidatedSnapshot = validate_snapshot(&bytes, &manifest, &trusted)
        .map_err(|e| err(&e.code, e.message))?;
    let text = String::from_utf8(bytes.clone())
        .map_err(|_| err("SNAPSHOT_INVALID", "Снимок не является текстом".to_string()))?;
    write_atomic(&state.copy_path, &text)?;
    Ok(validated.snapshot.rev.to_string())
}

/// Removes the local copy of the phone.
#[tauri::command]
pub fn phone_clear_copy(state: tauri::State<'_, PhoneState>) -> Result<(), AppErrorDto> {
    let _ = std::fs::remove_file(&state.copy_path);
    Ok(())
}

/// The local configuration of the phone.
#[tauri::command]
pub fn phone_get_config(state: tauri::State<'_, PhoneState>) -> Result<PhoneConfig, AppErrorDto> {
    let guard = state
        .config
        .lock()
        .map_err(|_| err("CONFIG_LOCKED", "Настройки телефона временно заняты".to_string()))?;
    Ok(guard.clone())
}

/// Writes the local configuration of the phone. The configuration never leaves
/// the device.
#[tauri::command]
pub fn phone_set_config(
    state: tauri::State<'_, PhoneState>,
    config: PhoneConfig,
) -> Result<PhoneConfig, AppErrorDto> {
    let text = serde_json::to_string(&config)
        .map_err(|e| err("CONFIG_FAILED", format!("Не удалось сохранить настройки: {e}")))?;
    write_atomic(&state.config_path, &text)?;
    let mut guard = state
        .config
        .lock()
        .map_err(|_| err("CONFIG_LOCKED", "Настройки телефона временно заняты".to_string()))?;
    *guard = config.clone();
    Ok(config)
}

/// Whether the command is allowed on the phone.
pub fn is_allowed(command: &str) -> bool {
    ALLOWED_PHONE_COMMANDS.contains(&command)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn t37_the_phone_has_no_command_of_a_work_mutation() {
        for command in ALLOWED_PHONE_COMMANDS {
            assert!(is_allowed(command));
        }
        // The commands of the desktop that change the work data are not
        // available on the phone.
        for forbidden in ["apply_changes", "read_workspace", "export_files", "run_backup"] {
            assert!(!is_allowed(forbidden), "{forbidden} must not be allowed on the phone");
        }
    }

    #[test]
    fn t37_the_copy_is_written_atomically() {
        let dir = std::env::temp_dir().join(format!("traceteam-phone-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("copy.json");
        write_atomic(&path, "{\"rev\":1}").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{\"rev\":1}");
        // The temporary file does not stay next to the copy.
        assert!(!dir.join("copy.tmp").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
