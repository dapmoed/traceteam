//! Tauri commands of the connection in the local network (C6, T36).
//!
//! The service is started and stopped by the user. The QR code is shown only
//! on request. The manifest and the payload are of one revision: the snapshot
//! is rebuilt from the database before the manifest is answered. Only the
//! diagnostic codes are written to the log.
#[cfg(desktop)]
use std::sync::atomic::{AtomicU64, Ordering};
#[cfg(desktop)]
use std::sync::{Arc, Mutex};

#[cfg(desktop)]
use serde::{Deserialize, Serialize};
#[cfg(desktop)]
use tauri::State;

#[cfg(desktop)]
use crate::commands::workspace::AppState;
#[cfg(desktop)]
use crate::sync::discovery::{self, Announcer, DiscoveredService};
#[cfg(desktop)]
use crate::sync::identity::ServerIdentity;
#[cfg(desktop)]
use crate::sync::pairing::{
    local_lan_ip, PairingView, SnapshotData, SnapshotProvider, SnapshotVersion, SnapshotV1, SyncServer,
    SyncState,
};
use crate::sync::pairing::{DeviceSummary, SyncError};
#[cfg(desktop)]
use crate::sync::server::ServiceStatus;
#[cfg(desktop)]
use crate::util::Clock;

#[cfg(desktop)]
#[derive(Default)]
pub struct SyncAppState {
    pub runtime: Mutex<Option<Arc<SyncState>>>,
    pub server: Mutex<Option<SyncServer>>,
    /// The moment of the last successful exchange, in seconds since the epoch.
    pub last_success: AtomicU64,
    /// The number of the clients that are connected now.
    pub active_clients: AtomicU64,
    /// The data of the application: the identity and the paired devices live
    /// here, so the trust of the phone survives a restart.
    pub app_data_dir: Mutex<Option<std::path::PathBuf>>,
    /// The announcement of the service in the local network. The descriptor is
    /// kept here until the service is stopped (review #43).
    pub discovery: Announcer,
}

/// The state of the service as the settings screen shows it.
#[cfg(desktop)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatusDto {
    pub running: bool,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub server_id: Option<String>,
    pub server_name: Option<String>,
    pub devices: usize,
    pub rev: i64,
    /// The moment of the last confirmed exchange with a paired device.
    pub last_success_at: Option<u64>,
    /// The moment of the last authenticated data request of a paired device.
    /// It is separate from the confirmed delivery (R14).
    pub last_request_at: Option<u64>,
    /// The revision that a paired device confirmed after the publication.
    pub confirmed_rev: Option<i64>,
    /// The moment of the last publication of the snapshot.
    pub snapshot_at: Option<u64>,
    /// Whether the search of the computers in the network is available.
    pub discovery_available: bool,
}

/// One computer that is found in the local network.
#[cfg(desktop)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredServiceDto {
    pub instance: String,
    pub host: String,
    pub port: u16,
    pub server_id: Option<String>,
}

#[cfg(desktop)]
fn snapshot_from_db(
    db: &Mutex<Option<rusqlite::Connection>>,
    clock: &Clock,
) -> Result<SnapshotData, SyncError> {
    let guard = db.lock().map_err(|_| SyncError::new("DB_LOCKED", "База данных недоступна"))?;
    let conn = guard
        .as_ref()
        .ok_or_else(|| SyncError::new("DB_CLOSED", "База данных закрыта на обслуживание"))?;
    crate::db::workspace::sync_as_of_day(conn, &clock.today_local())
        .map_err(|e| SyncError::new("DB_ERROR", format!("Не удалось обновить рабочий день: {}", e.message)))?;
    // The first snapshot is built by the same snapshot path as the following
    // ones (review #02): the allowed content is defined in one place.
    let snapshot = crate::sync::snapshot::build_snapshot(
        conn,
        "",
        &crate::util::iso_from_epoch(crate::sync::server::now_seconds()),
    )
    .map_err(|e| SyncError::new("DB_ERROR", e.message))?;
    Ok(SnapshotData::from_snapshot(snapshot))
}

/// The source of the fresh data of the database for the service (review #46,
/// #51). The version is read from `meta` without building the snapshot; the
/// snapshot is built only when the version changed.
#[cfg(desktop)]
struct DbSnapshotSource {
    db: Arc<Mutex<Option<rusqlite::Connection>>>,
    server_id: String,
    clock: Clock,
}

#[cfg(desktop)]
impl DbSnapshotSource {
    fn with_connection<T>(
        &self,
        work: impl FnOnce(&rusqlite::Connection, &str, &str) -> Result<T, SyncError>,
    ) -> Result<T, SyncError> {
        let guard = self
            .db
            .lock()
            .map_err(|_| SyncError::new("DB_LOCKED", "База данных недоступна"))?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| SyncError::new("DB_CLOSED", "База данных закрыта на обслуживание"))?;
        crate::db::workspace::sync_as_of_day(conn, &self.clock.today_local())
            .map_err(|e| SyncError::new("SNAPSHOT_READ_FAILED", e.message))?;
        work(conn, &self.server_id, &self.clock.now_iso())
    }
}

#[cfg(desktop)]
impl SnapshotProvider for DbSnapshotSource {
    fn version(&self) -> Result<SnapshotVersion, SyncError> {
        self.with_connection(|conn, _, _| {
            let (dataset_id, generation_id, rev, as_of_day) =
                crate::db::workspace::meta_version(conn).map_err(|e| {
                    SyncError::new(
                        "SNAPSHOT_READ_FAILED",
                        format!("Не удалось прочитать версию данных: {e}"),
                    )
                })?;
            Ok(SnapshotVersion {
                dataset_id,
                generation_id,
                rev,
                as_of_day,
            })
        })
    }

    fn load(&self) -> Result<SnapshotV1, SyncError> {
        self.with_connection(|conn, server_id, now_iso| {
            crate::sync::snapshot::build_snapshot(conn, server_id, now_iso)
                .map_err(|e| SyncError::new("SNAPSHOT_READ_FAILED", e.message))
        })
    }
}

/// Starts the announcement of the service in the local network. The failure
/// does not stop the service: the status honestly reports the search as
/// unavailable and the pairing by QR still works over the direct address.
#[cfg(desktop)]
fn start_announcement(state: &SyncState, sync: &SyncAppState, host: &str, port: u16) {
    match sync.discovery.start(state.server_id(), host, port) {
        Ok(()) => state.push_log("discovery_started".to_string()),
        Err(_) => state.push_log("discovery_unavailable".to_string()),
    }
}

/// Follows the change of the address of the computer: the QR and the
/// announcement always carry the current address, while the trusted identity
/// stays the same.
#[cfg(desktop)]
fn refresh_announcement(state: &SyncState, sync: &SyncAppState) {
    let Some((old_host, port)) = state.endpoint() else {
        return;
    };
    let host = local_lan_ip();
    if host == old_host {
        return;
    }
    state.set_endpoint(&host, port);
    start_announcement(state, sync, &host, port);
    state.push_log("endpoint_changed".to_string());
}

/// The state of the service, if it is started.
#[cfg(desktop)]
fn ensure_state(
    db: &Arc<Mutex<Option<rusqlite::Connection>>>,
    clock: &Clock,
    sync: &SyncAppState,
) -> Result<Arc<SyncState>, SyncError> {
    let mut runtime = sync
        .runtime
        .lock()
        .map_err(|_| SyncError::new("SYNC_LOCKED", "Синхронизация недоступна"))?;
    if let Some(state) = runtime.as_ref() {
        return Ok(Arc::clone(state));
    }
    let app_data_dir = {
        let dir = sync
            .app_data_dir
            .lock()
            .map_err(|_| SyncError::new("SYNC_STORAGE_UNAVAILABLE", "Хранилище приложения недоступно"))?;
        dir.clone().ok_or_else(|| {
            SyncError::new("SYNC_STORAGE_UNAVAILABLE", "Хранилище приложения недоступно")
        })?
    };
    // The stored identity is passed into the state without a fallback: the
    // server id and the certificate stay the same after stop/start, and an
    // unavailable secret storage is an explicit error (review #41, #42).
    let identity = ServerIdentity::load_or_generate(&app_data_dir)?;
    let snapshot = snapshot_from_db(db, clock)?;
    let state = Arc::new(SyncState::with_identity(snapshot, identity, None)?);
    // The identity and the paired devices live in the storage of the
    // application: the trust of the phone survives a restart.
    state.set_devices_path(crate::sync::devices::device_store_path(&app_data_dir));
    state.set_snapshot_source(Arc::new(DbSnapshotSource {
        db: Arc::clone(db),
        server_id: state.server_id().to_string(),
        clock: clock.clone(),
    }));
    let server = state.start_server("0.0.0.0:0")?;
    let port = server.addr.port();
    let host = local_lan_ip();
    state.set_endpoint(&host, port);
    start_announcement(&state, sync, &host, port);
    *sync.server.lock().map_err(|_| SyncError::new("SYNC_LOCKED", "Сервер недоступен"))? = Some(server);
    *runtime = Some(Arc::clone(&state));
    Ok(state)
}

/// Desktop: creates a new temporary QR (120 s); only called when the user explicitly asks for QR.
#[cfg(desktop)]
#[tauri::command]
pub fn start_pairing(
    db: State<AppState>,
    sync: State<SyncAppState>,
) -> Result<PairingView, SyncError> {
    let state = ensure_state(&db.db, &db.clock, &sync)?;
    refresh_announcement(&state, &sync);
    Ok(state.start_pairing())
}

/// Desktop: list paired devices (no secrets returned).
#[cfg(desktop)]
#[tauri::command]
pub fn sync_list_devices(sync: State<SyncAppState>) -> Result<Vec<DeviceSummary>, SyncError> {
    let runtime = sync
        .runtime
        .lock()
        .map_err(|_| SyncError::new("SYNC_LOCKED", "Синхронизация недоступна"))?;
    Ok(runtime.as_ref().map(|s| s.devices()).unwrap_or_default())
}

#[cfg(desktop)]
#[tauri::command]
pub fn sync_revoke_device(device_id: String, sync: State<SyncAppState>) -> Result<bool, SyncError> {
    let runtime = sync
        .runtime
        .lock()
        .map_err(|_| SyncError::new("SYNC_LOCKED", "Синхронизация недоступна"))?;
    match runtime.as_ref() {
        Some(state) => state.revoke_device_checked(&device_id),
        None => Ok(false),
    }
}

/// Stops the LAN server and clears the in-memory pairing state.
#[cfg(desktop)]
#[tauri::command]
pub fn sync_stop(sync: State<SyncAppState>) -> Result<(), SyncError> {
    // The announcement ends before the server closes: the service disappears
    // from the network as soon as the user stops it (review #43).
    sync.discovery.stop();
    let mut server = sync
        .server
        .lock()
        .map_err(|_| SyncError::new("SYNC_LOCKED", "Сервер недоступен"))?;
    if let Some(s) = server.take() {
        s.stop();
    }
    let mut runtime = sync
        .runtime
        .lock()
        .map_err(|_| SyncError::new("SYNC_LOCKED", "Синхронизация недоступна"))?;
    if let Some(state) = runtime.as_ref() {
        if let Some(last) = state.last_success_at() {
            sync.last_success.store(last, Ordering::SeqCst);
        }
    }
    *runtime = None;
    Ok(())
}

/// The state of the service for the settings screen.
#[cfg(desktop)]
#[tauri::command]
pub fn sync_status(sync: State<SyncAppState>) -> Result<SyncStatusDto, SyncError> {
    let runtime = sync
        .runtime
        .lock()
        .map_err(|_| SyncError::new("SYNC_LOCKED", "Синхронизация недоступна"))?;
    // The time of the confirmed exchange is kept separately from the time of
    // the snapshot rebuild (review #44).
    let stored_last = sync.last_success.load(Ordering::SeqCst);
    let stored_last = if stored_last == 0 { None } else { Some(stored_last) };
    let last = runtime
        .as_ref()
        .and_then(|state| state.last_success_at())
        .or(stored_last);
    let snapshot_at = runtime.as_ref().map(|state| state.snapshot_at());
    let last_request_at = runtime.as_ref().and_then(|state| state.last_request_at());
    let confirmed_rev = runtime.as_ref().and_then(|state| state.confirmed_rev());
    // The search is reported as available only while the announcement of the
    // service is active (review #43).
    let discovery_available = sync.discovery.is_active();
    Ok(match runtime.as_ref() {
        Some(state) => {
            let (host, port) = state
                .endpoint()
                .map(|(host, port)| (Some(host), Some(port)))
                .unwrap_or((None, None));
            SyncStatusDto {
                running: true,
                host,
                port,
                server_id: Some(state.server_id().to_string()),
                server_name: Some(state.server_name().to_string()),
                devices: state.devices().len(),
                rev: state.rev(),
                last_success_at: last,
                last_request_at,
                confirmed_rev,
                snapshot_at,
                discovery_available,
            }
        }
        None => SyncStatusDto {
            running: false,
            host: None,
            port: None,
            server_id: None,
            server_name: None,
            devices: 0,
            rev: 0,
            last_success_at: last,
            last_request_at,
            confirmed_rev,
            snapshot_at: None,
            discovery_available,
        },
    })
}

/// The manual rebuild of the snapshot of the running service. It does not
/// start a stopped service and does not advance the time of the confirmed
/// exchange: only a paired device that receives the data does (review #44).
#[cfg(desktop)]
#[tauri::command]
pub fn sync_refresh(sync: State<SyncAppState>) -> Result<i64, SyncError> {
    let runtime = sync
        .runtime
        .lock()
        .map_err(|_| SyncError::new("SYNC_LOCKED", "Синхронизация недоступна"))?;
    let Some(state) = runtime.as_ref() else {
        return Err(SyncError::new(
            "SYNC_NOT_RUNNING",
            "Сервис синхронизации остановлен",
        ));
    };
    refresh_announcement(state, &sync);
    state.refresh_snapshot()?;
    Ok(state.rev())
}

/// The search of the computers of the local network.
///
/// The search may be unavailable: the screen shows the repeated pairing
/// instead of an empty list. The wait for the answers of the network runs off
/// the main thread of the window, so the interface stays responsive.
#[cfg(desktop)]
#[tauri::command]
pub async fn sync_discover() -> Result<Vec<DiscoveredServiceDto>, SyncError> {
    tauri::async_runtime::spawn_blocking(|| {
        let found: Vec<DiscoveredService> = discovery::browse(1200);
        found
            .into_iter()
            .map(|service| DiscoveredServiceDto {
                instance: service.instance,
                host: service.host,
                port: service.port,
                server_id: service.server_id,
            })
            .collect()
    })
    .await
    .map_err(|_| SyncError::new("SYNC_DISCOVERY_FAILED", "Поиск компьютеров не завершён. Повторите действие."))
}

/// Native pair(qr) -> DeviceSummary (iOS adapter; secrets stay on the device side).
/// The paired session (token, pin, address) is stored in the OS secret storage
/// of the phone, so the next run without the network keeps the reading and
/// the next refresh receives the following revision (review #06).
#[tauri::command]
pub async fn pair_device(
    qr: String,
    expected_server_id: Option<String>,
    state: tauri::State<'_, crate::commands::phone::PhoneState>,
) -> Result<DeviceSummary, SyncError> {
    let app_data_dir = state
        .copy_path
        .parent()
        .map(std::path::Path::to_path_buf)
        .unwrap_or_else(|| std::path::PathBuf::from("."));
    tauri::async_runtime::spawn_blocking(move || {
        let store = crate::sync::identity::system_secret_store();
        crate::sync::phone_client::pair_and_save(
            store.as_ref(),
            &app_data_dir,
            &qr,
            expected_server_id.as_deref(),
        )
    })
    .await
    .map_err(|_| SyncError::new("PAIRING_FAILED", "Не удалось завершить сопряжение"))?
}

/// The state of the service for the screen: the fields that are not in the
/// status of the command.
#[cfg(desktop)]
pub fn status_of(state: Option<Arc<SyncState>>, last_success: Option<u64>) -> ServiceStatus {
    let Some(state) = state else {
        return ServiceStatus {
            last_success_at: last_success,
            ..ServiceStatus::default()
        };
    };
    let (host, port) = state
        .endpoint()
        .map(|(host, port)| (Some(host), Some(port)))
        .unwrap_or((None, None));
    ServiceStatus {
        running: true,
        host,
        port,
        server_id: Some(state.server_id().to_string()),
        server_name: Some(state.server_name().to_string()),
        devices: state.devices().len(),
        rev: state.rev(),
        last_success_at: last_success,
        last_request_at: state.last_request_at(),
        confirmed_rev: state.confirmed_rev(),
        active_clients: 0,
    }
}
