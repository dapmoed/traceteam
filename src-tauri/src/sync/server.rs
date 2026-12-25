//! The lifecycle of the service in the local network (C6, T36).
//!
//! The service is started and stopped by the user. The QR code is shown only
//! on request. The manifest and the payload are always of one revision: the
//! snapshot is rebuilt from the database before the manifest is answered, so
//! the client either receives both parts of one revision or repeats the
//! request. Only the diagnostic codes are written to the log.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use crate::sync::pairing::{SyncError, SyncServer, SyncState};

/// The state of the service as the screen shows it.
#[derive(Debug, Clone, Default)]
pub struct ServiceStatus {
    /// The service is running and the port is open.
    pub running: bool,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub server_id: Option<String>,
    pub server_name: Option<String>,
    /// The number of the paired devices.
    pub devices: usize,
    /// The revision of the data that the service serves now.
    pub rev: i64,
    /// The moment of the last successful exchange confirmed by a device.
    pub last_success_at: Option<u64>,
    /// The moment of the last authenticated data request (not a delivery).
    pub last_request_at: Option<u64>,
    /// The revision that a paired device confirmed after a publication.
    pub confirmed_rev: Option<i64>,
    /// The number of the devices that are connected now.
    pub active_clients: u64,
}

/// The service in the local network.
pub struct SyncService {
    state: Mutex<Option<Arc<SyncState>>>,
    server: Mutex<Option<SyncServer>>,
    last_success: Mutex<Option<u64>>,
    active_clients: AtomicU64,
}

impl Default for SyncService {
    fn default() -> Self {
        Self::new()
    }
}

impl SyncService {
    pub fn new() -> Self {
        Self {
            state: Mutex::new(None),
            server: Mutex::new(None),
            last_success: Mutex::new(None),
            active_clients: AtomicU64::new(0),
        }
    }

    /// The state of the service, if it is started.
    pub fn state(&self) -> Option<Arc<SyncState>> {
        self.state.lock().ok().and_then(|guard| guard.clone())
    }

    /// Remembers the moment of the last successful exchange.
    pub fn mark_success(&self, now: u64) {
        if let Ok(mut last) = self.last_success.lock() {
            *last = Some(now);
        }
    }

    /// The moment of the last successful exchange.
    pub fn last_success(&self) -> Option<u64> {
        self.last_success.lock().ok().and_then(|guard| *guard)
    }

    /// The number of the clients that are connected now.
    pub fn active_clients(&self) -> u64 {
        self.active_clients.load(Ordering::SeqCst)
    }

    /// Notes that a client has come and gone.
    pub fn client_finished(&self) {
        let _ = self.active_clients.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |value| {
            Some(value.saturating_sub(1))
        });
    }

    /// The state of the service for the screen.
    pub fn status(&self) -> ServiceStatus {
        let Some(state) = self.state() else {
            return ServiceStatus::default();
        };
        let (host, port) = state
            .endpoint()
            .map(|(host, port)| (Some(host), Some(port)))
            .unwrap_or((None, None));
        ServiceStatus {
            running: self.server.lock().map(|s| s.is_some()).unwrap_or(false),
            host,
            port,
            server_id: Some(state.server_id().to_string()),
            server_name: Some(state.server_name().to_string()),
            devices: state.devices().len(),
            rev: state.rev(),
            last_success_at: state.last_success_at().or_else(|| self.last_success()),
            last_request_at: state.last_request_at(),
            confirmed_rev: state.confirmed_rev(),
            active_clients: self.active_clients(),
        }
    }

    /// Stops the service and forgets the paired devices of the process.
    pub fn stop(&self) {
        if let Ok(mut server) = self.server.lock() {
            if let Some(server) = server.take() {
                server.stop();
            }
        }
        if let Ok(mut state) = self.state.lock() {
            *state = None;
        }
    }
}

/// The time of the exchange, in seconds since the epoch.
pub fn now_seconds() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// The error of the service when it cannot be started.
pub fn server_error(code: &str, message: impl Into<String>) -> SyncError {
    SyncError::new(code, message)
}
