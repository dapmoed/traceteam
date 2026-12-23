//! Tauri commands of the connection in the local network (C6, T36).
//!
//! The service is started and stopped by the user. The QR code is shown only
//! on request. The manifest and the payload are of one revision: the snapshot
//! is rebuilt from the database before the manifest is answered. Only the
//! diagnostic codes are written to the log.
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::commands::workspace::AppState;
use crate::sync::discovery::{self, DiscoveredService};
use crate::sync::identity::ServerIdentity;
use crate::sync::pairing::{
    local_lan_ip, pair_device as pair_device_impl, DeviceSummary, PairingView, SnapshotData,
    SyncError, SyncServer, SyncState,
};
use crate::sync::server::ServiceStatus;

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
}

/// The state of the service as the settings screen shows it.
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
    /// The moment of the last successful exchange.
    pub last_success_at: Option<u64>,
    /// Whether the search of the computers in the network is available.
    pub discovery_available: bool,
}

/// One computer that is found in the local network.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredServiceDto {
    pub instance: String,
    pub host: String,
    pub port: u16,
    pub server_id: Option<String>,
}

fn snapshot_from_db(db: &Mutex<Option<rusqlite::Connection>>) -> Result<SnapshotData, SyncError> {
    let guard = db.lock().map_err(|_| SyncError::new("DB_LOCKED", "База данных недоступна"))?;
    let conn = guard
        .as_ref()
        .ok_or_else(|| SyncError::new("DB_CLOSED", "База данных закрыта на обслуживание"))?;
    let workspace = crate::db::workspace::read_workspace(conn)
        .map_err(|e| SyncError::new("DB_ERROR", format!("Не удалось прочитать данные: {}", e.message)))?;
    let value = serde_json::to_value(&workspace)
        .map_err(|e| SyncError::new("DB_ERROR", format!("Не удалось подготовить снимок: {e}")))?;
    SnapshotData::from_workspace_value(&value)
}

/// The source of the fresh data of the database for the service. The snapshot
/// is built by the module of T35, so the service and the phone speak the
/// same protocol.
fn snapshot_source(
    db: Arc<Mutex<Option<rusqlite::Connection>>>,
    server_id: String,
) -> Arc<crate::sync::pairing::SnapshotSource> {
    Arc::new(move || {
        let guard = db
            .lock()
            .map_err(|_| SyncError::new("DB_LOCKED", "База данных недоступна"))?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| SyncError::new("DB_CLOSED", "База данных закрыта на обслуживание"))?;
        let snapshot = crate::sync::snapshot::build_snapshot(
            conn,
            &server_id,
            &crate::util::iso_from_epoch(crate::sync::server::now_seconds()),
        )
        .map_err(|e| SyncError::new("SNAPSHOT_READ_FAILED", e.message))?;
        Ok(snapshot)
    })
}

/// The state of the service, if it is started.
fn ensure_state(
    db: &Arc<Mutex<Option<rusqlite::Connection>>>,
    sync: &SyncAppState,
) -> Result<Arc<SyncState>, SyncError> {
    let mut runtime = sync
        .runtime
        .lock()
        .map_err(|_| SyncError::new("SYNC_LOCKED", "Синхронизация недоступна"))?;
    if let Some(state) = runtime.as_ref() {
        return Ok(Arc::clone(state));
    }
    let snapshot = snapshot_from_db(db)?;
    let state = Arc::new(SyncState::new(snapshot, None, None)?);
    // The identity and the paired devices live in the storage of the
    // application: the trust of the phone survives a restart.
    if let Ok(dir) = sync.app_data_dir.lock() {
        if let Some(dir) = dir.as_ref() {
            let _ = ServerIdentity::load_or_generate(dir);
            state.set_devices_path(crate::sync::devices::device_store_path(dir));
        }
    }
    state.set_snapshot_source(snapshot_source(Arc::clone(db), state.server_id().to_string()));
    let server = state.start_server("0.0.0.0:0")?;
    let port = server.addr.port();
    let host = local_lan_ip();
    state.set_endpoint(&host, port);
    *sync.server.lock().map_err(|_| SyncError::new("SYNC_LOCKED", "Сервер недоступен"))? = Some(server);
    *runtime = Some(Arc::clone(&state));
    Ok(state)
}

/// Desktop: creates a new temporary QR (120 s); only called when the user explicitly asks for QR.
#[tauri::command]
pub fn start_pairing(
    db: State<AppState>,
    sync: State<SyncAppState>,
) -> Result<PairingView, SyncError> {
    let state = ensure_state(&db.db, &sync)?;
    Ok(state.start_pairing())
}

/// Desktop: list paired devices (no secrets returned).
#[tauri::command]
pub fn sync_list_devices(sync: State<SyncAppState>) -> Result<Vec<DeviceSummary>, SyncError> {
    let runtime = sync
        .runtime
        .lock()
        .map_err(|_| SyncError::new("SYNC_LOCKED", "Синхронизация недоступна"))?;
    Ok(runtime.as_ref().map(|s| s.devices()).unwrap_or_default())
}

#[tauri::command]
pub fn sync_revoke_device(device_id: String, sync: State<SyncAppState>) -> Result<bool, SyncError> {
    let runtime = sync
        .runtime
        .lock()
        .map_err(|_| SyncError::new("SYNC_LOCKED", "Синхронизация недоступна"))?;
    Ok(runtime.as_ref().map(|s| s.revoke_device(&device_id)).unwrap_or(false))
}

/// Stops the LAN server and clears the in-memory pairing state.
#[tauri::command]
pub fn sync_stop(sync: State<SyncAppState>) -> Result<(), SyncError> {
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
    *runtime = None;
    Ok(())
}

/// The state of the service for the settings screen.
#[tauri::command]
pub fn sync_status(sync: State<SyncAppState>) -> Result<SyncStatusDto, SyncError> {
    let runtime = sync
        .runtime
        .lock()
        .map_err(|_| SyncError::new("SYNC_LOCKED", "Синхронизация недоступна"))?;
    let last_success = sync.last_success.load(Ordering::SeqCst);
    let last = if last_success == 0 { None } else { Some(last_success) };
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
                discovery_available: true,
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
            discovery_available: true,
        },
    })
}

/// The manual update of the snapshot of the service.
#[tauri::command]
pub fn sync_refresh(db: State<AppState>, sync: State<SyncAppState>) -> Result<i64, SyncError> {
    let state = ensure_state(&db.db, &sync)?;
    state.refresh_snapshot();
    let rev = state.rev();
    sync.last_success
        .store(crate::sync::server::now_seconds(), Ordering::SeqCst);
    Ok(rev)
}

/// The search of the computers of the local network.
///
/// The search may be unavailable: the screen shows the repeated pairing
/// instead of an empty list.
#[tauri::command]
pub fn sync_discover() -> Result<Vec<DiscoveredServiceDto>, SyncError> {
    let found: Vec<DiscoveredService> = discovery::browse(1200);
    Ok(found
        .into_iter()
        .map(|service| DiscoveredServiceDto {
            instance: service.instance,
            host: service.host,
            port: service.port,
            server_id: service.server_id,
        })
        .collect())
}

/// Native pair(qr) -> DeviceSummary (iOS adapter; secrets stay on the device side).
#[tauri::command]
pub fn pair_device(qr: String, expected_server_id: Option<String>) -> Result<DeviceSummary, SyncError> {
    let paired = pair_device_impl(&qr, expected_server_id.as_deref())?;
    Ok(paired.summary)
}

/// The state of the service for the screen: the fields that are not in the
/// status of the command.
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
        active_clients: 0,
    }
}
