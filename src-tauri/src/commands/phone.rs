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
use crate::sync::identity::system_secret_store;
use crate::sync::manifest::ManifestV1;
use crate::sync::phone_client::{
    self, PhoneRefresh, PHONE_META_FILE,
};
use crate::sync::snapshot::{validate_snapshot, TrustedSource, ValidatedSnapshot};
use crate::sync::SyncError;

/// Builds the real handler of the phone and its command list from one token
/// list. A test checks exactly this list, so the allowed set cannot drift from
/// the handlers that are registered on iOS (review #40).
macro_rules! define_phone_handler {
    ($($path:path),* $(,)?) => {
        /// The paths of the commands that are actually registered on iOS.
        pub const PHONE_HANDLER_PATHS: &[&str] = &[ $( stringify!($path) ),* ];

        /// Plain names of the commands of the mobile handler.
        pub fn handler_command_names() -> Vec<&'static str> {
            PHONE_HANDLER_PATHS
                .iter()
                .map(|path| path.rsplit("::").next().unwrap_or(path))
                .collect()
        }

        /// The iOS handler: generated from exactly the same list.
        pub fn handler<R: tauri::Runtime>(
        ) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static {
            fn typed<R: tauri::Runtime, F>(handler: F) -> F
            where
                F: Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static,
            {
                handler
            }
            typed::<R, _>(tauri::generate_handler![ $( $path ),* ])
        }
    };
}

define_phone_handler!(
    crate::commands::phone::phone_read_copy,
    crate::commands::phone::phone_publish_copy,
    crate::commands::phone::phone_clear_copy,
    crate::commands::phone::phone_get_config,
    crate::commands::phone::phone_set_config,
    crate::commands::phone::phone_load_state,
    crate::commands::phone::phone_refresh_copy,
    crate::sync::commands::pair_device,
    crate::commands::phone::phone_scan_qr,
);

/// The commands that the phone is allowed to call: reading the copy, replacing
/// it with a validated snapshot, the local configuration and pairing. There is
/// no working database, export, backup or server command here.
pub const ALLOWED_PHONE_COMMANDS: &[&str] = &[
    "phone_read_copy",
    "phone_publish_copy",
    "phone_clear_copy",
    "phone_get_config",
    "phone_set_config",
    "phone_load_state",
    "phone_refresh_copy",
    "pair_device",
    "phone_scan_qr",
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

/// The state of the phone for the interface: the stored copy, the local
/// configuration, the moment of the last successful receipt and whether the
/// phone is paired. Secrets (token and pin) never leave the OS storage.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PhoneStateDto {
    pub copy_json: Option<String>,
    pub config: PhoneConfig,
    pub last_success_at: Option<u64>,
    pub paired: bool,
}

fn app_data_dir_of(state: &PhoneState) -> PathBuf {
    state
        .copy_path
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."))
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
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
    let _ = std::fs::remove_file(app_data_dir_of(&state).join(PHONE_META_FILE));
    Ok(())
}

/// The stored state of the phone for the first render and for the return to
/// the application (review #06, #39).
#[tauri::command]
pub fn phone_load_state(state: tauri::State<'_, PhoneState>) -> Result<PhoneStateDto, AppErrorDto> {
    let copy_json = std::fs::read_to_string(&state.copy_path).ok();
    let config = state
        .config
        .lock()
        .map_err(|_| err("CONFIG_LOCKED", "Настройки телефона временно заняты".to_string()))?
        .clone();
    let app_data_dir = app_data_dir_of(&state);
    let meta = phone_client::read_sync_meta(&app_data_dir.join(PHONE_META_FILE));
    let store = system_secret_store();
    let paired = phone_client::load_session(store.as_ref(), &app_data_dir)
        .map(|session| session.is_some())
        .unwrap_or(false);
    Ok(PhoneStateDto {
        copy_json,
        config,
        last_success_at: meta.map(|m| m.last_success_at).filter(|v| *v > 0),
        paired,
    })
}

/// Receives the fresh copy from the paired computer through the native TLS
/// client, checks it and replaces the local copy atomically. The previous
/// copy stays in place after a network error or a refused check; a change of
/// the generation is returned as `SNAPSHOT_GENERATION_CHANGED` until the user
/// confirms it (review #06).
#[tauri::command]
pub fn phone_refresh_copy(
    state: tauri::State<'_, PhoneState>,
    accept_generation: Option<bool>,
) -> Result<PhoneRefresh, SyncError> {
    let app_data_dir = app_data_dir_of(&state);
    let meta_path = app_data_dir.join(PHONE_META_FILE);
    let store = system_secret_store();
    phone_client::refresh_copy(
        store.as_ref(),
        &app_data_dir,
        &state.copy_path,
        &meta_path,
        accept_generation.unwrap_or(false),
        now_secs(),
    )
}

/// Reads the stored configuration of the phone; a missing or broken file
/// gives the default configuration.
pub fn load_config(path: &Path) -> PhoneConfig {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<PhoneConfig>(&text).ok())
        .unwrap_or_default()
}

/// Opens the native camera scanner of the phone and returns the pairing QR
/// code, or `None` when the user cancelled the scan. The webview on iOS has
/// no working `BarcodeDetector`, so the camera is handled by the Swift plugin
/// on AVFoundation (T06, T37).
#[tauri::command(async)]
pub fn phone_scan_qr<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<Option<String>, AppErrorDto> {
    #[cfg(target_os = "ios")]
    {
        traceteam_qr_scan::scan_qr(&app).map_err(|e| AppErrorDto {
            code: e.code,
            message: e.message,
            field: None,
            retryable: false,
        })
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = app;
        Err(err(
            "QR_SCAN_UNAVAILABLE",
            "Сканирование QR доступно только в приложении на iPhone".to_string(),
        ))
    }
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

/// Whether the command is allowed on the phone. The check goes through the
/// real handler list, not a separate constant.
pub fn is_allowed(command: &str) -> bool {
    PHONE_HANDLER_PATHS
        .iter()
        .any(|path| path.rsplit("::").next() == Some(command))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn t37_the_phone_has_no_command_of_a_work_mutation() {
        for command in ALLOWED_PHONE_COMMANDS {
            assert!(is_allowed(command));
        }
        // The registered mobile handlers are exactly the allowed phone commands.
        assert_eq!(handler_command_names(), ALLOWED_PHONE_COMMANDS.to_vec());
        // The commands of the desktop that change the work data, export,
        // restore or run the server are not available on the phone.
        for forbidden in [
            "apply_changes",
            "read_workspace",
            "export_files",
            "run_backup",
            "restore_backup",
            "start_pairing",
            "sync_refresh",
            "load_calendar_source",
            "open_jira_issue",
        ] {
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
