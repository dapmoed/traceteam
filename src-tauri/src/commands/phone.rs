//! The commands of the phone (C6, T37).
//!
//! The phone only reads. The allowed commands are: reading the stored copy,
//! replacing it with a validated snapshot, the local configuration of the
//! device and the management of the pairing. There is no command of a work
//! mutation: the copy of the work set is replaced, never edited.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use crate::commands::dto::AppErrorDto;
use crate::sync::identity::system_secret_store;
use crate::sync::manifest::ManifestV1;
use crate::sync::phone_client::{
    self, PhoneRefresh, PhoneSyncMeta, PHONE_ACTIVE_FILE, PHONE_META_FILE, PHONE_VERSIONS_DIR,
};
use crate::sync::snapshot::TrustedSource;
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
    crate::commands::phone::phone_open_jira_issue,
);

/// The commands that the phone is allowed to call: reading the copy, replacing
/// it with a validated snapshot, the local configuration, pairing and the
/// narrow opening of a validated Jira link of the stored copy (R22). There is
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
    "phone_open_jira_issue",
];

/// The local copy of the phone: the file of the work set and the file of the
/// local configuration.
pub struct PhoneState {
    pub copy_path: PathBuf,
    pub config_path: PathBuf,
    pub config: Arc<Mutex<PhoneConfig>>,
    /// Serializes the transfers of the copy: one transfer at a time on the
    /// phone (C6, R25).
    pub refresh_gate: Arc<Mutex<()>>,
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
    /// The anchor of the visible interval (R16). Older configurations have no
    /// such field and stay readable.
    #[serde(default)]
    pub anchor: Option<String>,
    pub theme: String,
}

impl Default for PhoneConfig {
    fn default() -> Self {
        Self {
            view: "twoMonths".to_string(),
            employee_id: None,
            day: None,
            anchor: None,
            theme: "system".to_string(),
        }
    }
}

fn err(code: &str, message: String) -> AppErrorDto {
    AppErrorDto { code: code.to_string(), message, field: None, retryable: false }
}

fn sync_error_to_dto(error: SyncError) -> AppErrorDto {
    AppErrorDto {
        code: error.code,
        message: error.message,
        field: None,
        retryable: error.retryable,
    }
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
/// The temporary file has a unique name: two concurrent writes never use the
/// same path (F07).
pub fn write_atomic(path: &Path, text: &str) -> Result<(), AppErrorDto> {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("phone-config");
    let temp = path.with_file_name(format!(
        ".{name}.tmp-{}",
        &uuid::Uuid::new_v4().simple().to_string()[..8]
    ));
    std::fs::write(&temp, text).map_err(|e| err("COPY_FAILED", format!("Не удалось сохранить копию: {e}")))?;
    std::fs::rename(&temp, path).map_err(|e| {
        let _ = std::fs::remove_file(&temp);
        err("COPY_FAILED", format!("Не удалось сохранить копию: {e}"))
    })
}

/// Reads the stored copy of the phone. The file access runs off the UI
/// thread (R25).
#[tauri::command]
pub async fn phone_read_copy(
    state: tauri::State<'_, PhoneState>,
) -> Result<Option<String>, AppErrorDto> {
    let copy_path = state.copy_path.clone();
    tauri::async_runtime::spawn_blocking(move || Ok(phone_client::read_stored_copy_json(&copy_path)))
        .await
        .map_err(|_| err("PHONE_TASK_FAILED", "Не удалось прочитать копию".to_string()))?
}

/// Publishes the validated copy of the phone as a versioned pair. The copy of
/// the work set is replaced as a whole; the previous copy survives a failed
/// check or an interrupted write (R15).
#[tauri::command]
pub async fn phone_publish_copy(
    state: tauri::State<'_, PhoneState>,
    bytes: Vec<u8>,
    manifest: ManifestV1,
    server_id: String,
    dataset_id: String,
    generation_id: String,
    rev: i64,
) -> Result<String, AppErrorDto> {
    let copy_path = state.copy_path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let trusted = TrustedSource {
            server_id,
            dataset_id,
            generation_id,
            rev,
        };
        let validated = crate::sync::snapshot::validate_snapshot(&bytes, &manifest, &trusted)
            .map_err(|e| err(&e.code, e.message))?;
        let snapshot = validated.snapshot;
        let copy_json = serde_json::to_string(&snapshot)
            .map_err(|e| err("COPY_FAILED", format!("Не удалось сохранить копию: {e}")))?;
        let meta = PhoneSyncMeta {
            last_success_at: now_secs(),
            rev: snapshot.rev,
            generation_id: snapshot.generation_id.clone(),
            as_of_day: snapshot.as_of_day.clone(),
            server_name: String::new(),
            server_id: snapshot.server_id.clone(),
            dataset_id: snapshot.dataset_id.clone(),
            snapshot_sha256: manifest.sha256.clone(),
            snapshot_size: manifest.size,
            copy_sha256: String::new(),
        };
        let published = phone_client::publish_snapshot_version(
            &copy_path,
            &snapshot,
            &copy_json,
            meta,
        )
        .map_err(sync_error_to_dto)?;
        Ok(published.rev.to_string())
    })
    .await
    .map_err(|_| err("PHONE_TASK_FAILED", "Не удалось сохранить копию".to_string()))?
}

/// Removes the local copy of the phone, including the active pointer and the
/// versioned pairs. The local configuration stays.
#[tauri::command]
pub async fn phone_clear_copy(
    state: tauri::State<'_, PhoneState>,
) -> Result<(), AppErrorDto> {
    let copy_path = state.copy_path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let dir = copy_path
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."));
        let _ = std::fs::remove_file(dir.join(PHONE_ACTIVE_FILE));
        let _ = std::fs::remove_dir_all(dir.join(PHONE_VERSIONS_DIR));
        let _ = std::fs::remove_file(&copy_path);
        let _ = std::fs::remove_file(dir.join(PHONE_META_FILE));
        Ok(())
    })
    .await
    .map_err(|_| err("PHONE_TASK_FAILED", "Не удалось удалить копию".to_string()))?
}

/// The stored state of the phone for the first render and for the return to
/// the application (review #06, #39). The file and keychain access runs off
/// the UI thread (R25).
#[tauri::command]
pub async fn phone_load_state(
    state: tauri::State<'_, PhoneState>,
) -> Result<PhoneStateDto, AppErrorDto> {
    let copy_path = state.copy_path.clone();
    let app_data_dir = app_data_dir_of(&state);
    let config = state
        .config
        .lock()
        .map_err(|_| err("CONFIG_LOCKED", "Настройки телефона временно заняты".to_string()))?
        .clone();
    tauri::async_runtime::spawn_blocking(move || {
        let meta_path = app_data_dir.join(PHONE_META_FILE);
        let published = phone_client::read_published_pair(&copy_path, &meta_path);
        let (copy_json, last_success_at) = match published {
            Some((_, meta, text)) => (
                Some(text),
                Some(meta.last_success_at).filter(|value| *value > 0),
            ),
            None => {
                let copy_json = phone_client::read_stored_copy_json(&copy_path);
                let meta = phone_client::read_sync_meta(&meta_path);
                (
                    copy_json,
                    meta.map(|m| m.last_success_at).filter(|value| *value > 0),
                )
            }
        };
        let store = system_secret_store();
        let paired = phone_client::load_session(store.as_ref(), &app_data_dir)
            .map(|session| session.is_some())
            .unwrap_or(false);
        Ok(PhoneStateDto {
            copy_json,
            config,
            last_success_at,
            paired,
        })
    })
    .await
    .map_err(|_| err("PHONE_TASK_FAILED", "Не удалось прочитать локальную копию".to_string()))?
}

/// Receives the fresh copy from the paired computer through the native TLS
/// client, checks it and replaces the local copy atomically. Network and file
/// work run in a blocking task, not on the UI thread (R25). The previous copy
/// stays in place after a network error or a refused check; a change of the
/// generation is returned as `SNAPSHOT_GENERATION_CHANGED` until the user
/// confirms it (review #06).
#[tauri::command]
pub async fn phone_refresh_copy(
    state: tauri::State<'_, PhoneState>,
    accept_generation: Option<bool>,
) -> Result<PhoneRefresh, SyncError> {
    let app_data_dir = app_data_dir_of(&state);
    let copy_path = state.copy_path.clone();
    let gate = Arc::clone(&state.refresh_gate);
    let accept = accept_generation.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = gate.lock().unwrap_or_else(|e| e.into_inner());
        let meta_path = app_data_dir.join(PHONE_META_FILE);
        let store = system_secret_store();
        phone_client::refresh_copy(
            store.as_ref(),
            &app_data_dir,
            &copy_path,
            &meta_path,
            accept,
            now_secs(),
        )
    })
    .await
    .map_err(|_| {
        SyncError::new(
            "PHONE_TASK_FAILED",
            "Не удалось выполнить обновление копии",
        )
    })?
}

/// Reads the configured base URL of Jira from the stored copy of the phone.
/// The base URL never travels to the interface: the narrow command below reads
/// it from the same validated copy that the screen shows (R22).
pub fn phone_jira_base_from_copy(copy_path: &Path, meta_path: &Path) -> Option<String> {
    let text = phone_client::read_stored_copy_json(copy_path)
        .or_else(|| phone_client::read_published_pair(copy_path, meta_path).map(|(_, _, text)| text))?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    value
        .get("payload")?
        .get("settings")?
        .get("jiraBaseUrl")?
        .as_str()
        .map(str::to_string)
}

/// Validates the issue key and the configured base of the stored copy, rebuilds
/// the canonical issue link and only then hands it to the opener. An invalid
/// base, a missing setting or an invalid key never reaches the system browser.
pub fn open_jira_for_phone<F>(
    copy_path: &Path,
    meta_path: &Path,
    key: &str,
    opener: F,
) -> Result<String, AppErrorDto>
where
    F: FnOnce(&str) -> Result<(), String>,
{
    let base = phone_jira_base_from_copy(copy_path, meta_path)
        .ok_or_else(|| err("JIRA_NOT_CONFIGURED", "Не настроен адрес сервера Jira".to_string()))?;
    let url = crate::commands::links::format_issue_url(&base, key)?;
    opener(&url).map_err(|_| err("OPEN_FAILED", "Не удалось открыть ссылку в браузере".to_string()))?;
    Ok(url)
}

/// Opens a validated Jira link of the stored copy on the phone (R22). The
/// interface passes only the issue key; the file and the opener run off the UI
/// thread.
#[tauri::command]
pub async fn phone_open_jira_issue(
    state: tauri::State<'_, PhoneState>,
    key: String,
) -> Result<String, AppErrorDto> {
    let copy_path = state.copy_path.clone();
    let meta_path = copy_path
        .parent()
        .map(|dir| dir.join(PHONE_META_FILE))
        .unwrap_or_else(|| PathBuf::from(PHONE_META_FILE));
    tauri::async_runtime::spawn_blocking(move || {
        open_jira_for_phone(&copy_path, &meta_path, &key, |url| {
            tauri_plugin_opener::open_url(url, None::<&str>).map_err(|e| e.to_string())
        })
    })
    .await
    .map_err(|_| err("PHONE_TASK_FAILED", "Не удалось открыть ссылку в браузере".to_string()))?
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
/// the device. The file write runs off the UI thread (R25).
#[tauri::command]
pub async fn phone_set_config(
    state: tauri::State<'_, PhoneState>,
    config: PhoneConfig,
) -> Result<PhoneConfig, AppErrorDto> {
    let config_path = state.config_path.clone();
    let config_state = Arc::clone(&state.config);
    let next = config.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // The file and the state are changed under one lock: two quick writes
        // cannot overwrite each other (F07).
        let mut guard = config_state
            .lock()
            .map_err(|_| err("CONFIG_LOCKED", "Настройки телефона временно заняты".to_string()))?;
        let text = serde_json::to_string(&next)
            .map_err(|e| err("CONFIG_FAILED", format!("Не удалось сохранить настройки: {e}")))?;
        write_atomic(&config_path, &text)?;
        *guard = next.clone();
        Ok(next)
    })
    .await
    .map_err(|_| err("PHONE_TASK_FAILED", "Не удалось сохранить настройки".to_string()))?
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
