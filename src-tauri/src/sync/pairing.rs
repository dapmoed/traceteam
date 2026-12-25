//! Local LAN pairing and snapshot delivery over pinned TLS (C6, T06).
//!
//! Routes: POST /v1/pair, GET /v1/manifest, GET /v1/snapshot, POST /v1/confirm.
//! The pairing secret lives only in memory and is never written to diagnostics.
use std::fmt;
use std::io::{Read, Write};
use std::net::{
    IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener, TcpStream, ToSocketAddrs,
};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::RngCore;
use rustls::pki_types::ServerName;
use rustls::{ClientConnection, ServerConnection, StreamOwned};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::sync::identity::{pinned_client_config, ServerIdentity};
use crate::util::iso_from_epoch;

pub use crate::sync::manifest::ManifestV1;
use crate::sync::manifest::sha256_hex;
pub use crate::sync::snapshot::{strip_trash, SnapshotV1};

pub const PROTOCOL_VERSION: u8 = 1;
pub const PAIRING_TTL_SECONDS: u64 = 120;
pub const QR_PREFIX: &str = "traceteam-pair-v1:";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncError {
    pub code: String,
    pub message: String,
    pub retryable: bool,
}

impl SyncError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        SyncError {
            code: code.to_string(),
            message: message.into(),
            retryable: false,
        }
    }

    pub fn retryable(code: &str, message: impl Into<String>) -> Self {
        SyncError {
            code: code.to_string(),
            message: message.into(),
            retryable: true,
        }
    }
}

impl fmt::Display for SyncError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for SyncError {}


fn random_token() -> String {
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

/// Only loopback, private, link-local or .local addresses are accepted for pairing.
pub fn is_lan_host(host: &str) -> bool {
    let host = host.trim().trim_start_matches('[').trim_end_matches(']');
    if host.is_empty() {
        return false;
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => is_lan_v4(v4),
            IpAddr::V6(v6) => is_lan_v6(v6),
        };
    }
    let lower = host.to_ascii_lowercase();
    if lower == "localhost" || lower.ends_with(".local") {
        return true;
    }
    // Hostname must look like a plain DNS label sequence, not a URL.
    lower
        .split('.')
        .all(|label| !label.is_empty() && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
}

fn is_lan_v4(ip: Ipv4Addr) -> bool {
    ip.is_loopback() || ip.is_private() || ip.is_link_local()
}

fn is_lan_v6(ip: Ipv6Addr) -> bool {
    let segments = ip.segments();
    ip.is_loopback() || (segments[0] & 0xfe00) == 0xfc00 || (segments[0] & 0xffc0) == 0xfe80
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PairingPayload {
    pub v: u8,
    pub host: String,
    pub port: u16,
    #[serde(rename = "serverId")]
    pub server_id: String,
    #[serde(rename = "serverName")]
    pub server_name: String,
    pub pin: String,
    pub secret: String,
}

impl PairingPayload {
    pub fn to_qr(&self) -> Result<String, SyncError> {
        let json = serde_json::to_vec(self).map_err(|e| SyncError::new("INVALID_QR", e.to_string()))?;
        Ok(format!("{QR_PREFIX}{}", URL_SAFE_NO_PAD.encode(json)))
    }

    pub fn parse_qr(qr: &str) -> Result<Self, SyncError> {
        let trimmed = qr.trim();
        if trimmed.contains("://") && !trimmed.starts_with(QR_PREFIX) {
            return Err(SyncError::new("INVALID_QR", "Недопустимый формат QR-кода"));
        }
        let encoded = trimmed
            .strip_prefix(QR_PREFIX)
            .ok_or_else(|| SyncError::new("INVALID_QR", "Неизвестный формат QR-кода"))?;
        let raw = URL_SAFE_NO_PAD
            .decode(encoded)
            .map_err(|_| SyncError::new("INVALID_QR", "Повреждённый QR-код"))?;
        let payload: PairingPayload = serde_json::from_slice(&raw)
            .map_err(|_| SyncError::new("INVALID_QR", "Повреждённые данные QR-кода"))?;
        payload.validate()?;
        Ok(payload)
    }

    pub fn validate(&self) -> Result<(), SyncError> {
        if self.v != PROTOCOL_VERSION {
            return Err(SyncError::new("INVALID_QR", "Неподдерживаемая версия QR-кода"));
        }
        if !is_lan_host(&self.host) {
            return Err(SyncError::new("INVALID_QR", "Адрес сервера не относится к локальной сети"));
        }
        if self.port == 0 {
            return Err(SyncError::new("INVALID_QR", "Некорректный порт сервера"));
        }
        if self.server_id.trim().is_empty() || self.server_name.trim().is_empty() {
            return Err(SyncError::new("INVALID_QR", "В QR-коде нет идентификатора сервера"));
        }
        if self.pin.len() != 43 || !self.pin.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
            return Err(SyncError::new("INVALID_QR", "Некорректная привязка TLS"));
        }
        if self.secret.len() < 16 {
            return Err(SyncError::new("INVALID_QR", "Некорректный одноразовый секрет"));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PairingView {
    pub version: u8,
    pub qr: String,
    pub server_id: String,
    pub host: String,
    pub port: u16,
    pub server_name: String,
    pub pin: String,
    pub expires_at: u64,
    pub ttl_seconds: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeviceSummary {
    pub device_id: String,
    pub server_id: String,
    pub paired_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairResponse {
    pub device_id: String,
    pub token: String,
    pub server_id: String,
    pub paired_at: String,
}

/// The answer to the confirmation of a delivered copy (R14). Only the
/// version that is published now can be confirmed; a late confirmation of an
/// older revision is answered with `accepted: false` and does not advance the
/// delivery status.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmResponse {
    pub accepted: bool,
    pub confirmed_rev: Option<i64>,
    pub current_rev: i64,
}



#[derive(Debug, Clone)]
pub struct SnapshotData {
    pub dataset_id: String,
    pub generation_id: String,
    pub rev: i64,
    pub as_of_day: String,
    pub payload: Value,
}

impl SnapshotData {
    /// Reads the fixed T02 workspace fixture and strips trash data from the snapshot.
    pub fn from_workspace_json(text: &str) -> Result<Self, SyncError> {
        let value: Value = serde_json::from_str(text)
            .map_err(|e| SyncError::new("INVALID_SNAPSHOT", format!("Некорректный набор данных: {e}")))?;
        Self::from_workspace_value(&value)
    }

    pub fn from_workspace_value(value: &Value) -> Result<Self, SyncError> {
        let dataset_id = value
            .get("datasetId")
            .and_then(Value::as_str)
            .ok_or_else(|| SyncError::new("INVALID_SNAPSHOT", "В наборе нет datasetId"))?
            .to_string();
        let generation_id = value
            .get("generationId")
            .and_then(Value::as_str)
            .ok_or_else(|| SyncError::new("INVALID_SNAPSHOT", "В наборе нет generationId"))?
            .to_string();
        let rev = value
            .get("rev")
            .and_then(Value::as_i64)
            .ok_or_else(|| SyncError::new("INVALID_SNAPSHOT", "В наборе нет ревизии"))?;
        let as_of_day = value
            .get("asOfDay")
            .and_then(Value::as_str)
            .ok_or_else(|| SyncError::new("INVALID_SNAPSHOT", "В наборе нет отчётной даты"))?
            .to_string();
        Ok(SnapshotData {
            dataset_id,
            generation_id,
            rev,
            as_of_day,
            payload: crate::sync::snapshot::read_only_payload_value(value),
        })
    }

    /// Wraps a snapshot built by the shared snapshot path, so the first
    /// snapshot and the following ones have one allowed content.
    pub fn from_snapshot(snapshot: SnapshotV1) -> Self {
        Self {
            dataset_id: snapshot.dataset_id,
            generation_id: snapshot.generation_id,
            rev: snapshot.rev,
            as_of_day: snapshot.as_of_day,
            payload: snapshot.payload,
        }
    }
}

/// Best-effort local LAN IPv4 address for the QR payload; falls back to loopback.
pub fn local_lan_ip() -> String {
    if let Ok(socket) = std::net::UdpSocket::bind("0.0.0.0:0") {
        if socket.connect("192.168.0.1:9").is_ok() {
            if let Ok(addr) = socket.local_addr() {
                if let IpAddr::V4(v4) = addr.ip() {
                    if !v4.is_loopback() && !v4.is_unspecified() {
                        return v4.to_string();
                    }
                }
            }
        }
    }
    "127.0.0.1".to_string()
}

struct PairingSession {
    secret: String,
    expires_at: u64,
    used: bool,
}

struct DeviceRecord {
    device_id: String,
    token_hash: String,
    paired_at: String,
    revoked: bool,
    name: Option<String>,
    last_request_at: Option<u64>,
    confirmed_rev: Option<i64>,
    confirmed_generation_id: Option<String>,
    confirmed_at: Option<u64>,
}

/// The version of the work set that the snapshot represents (review #46, #51):
/// the generation, the revision and the working day of the source.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SnapshotVersion {
    pub dataset_id: String,
    pub generation_id: String,
    pub rev: i64,
    pub as_of_day: String,
}

impl SnapshotVersion {
    pub fn of(snapshot: &SnapshotV1) -> Self {
        SnapshotVersion {
            dataset_id: snapshot.dataset_id.clone(),
            generation_id: snapshot.generation_id.clone(),
            rev: snapshot.rev,
            as_of_day: snapshot.as_of_day.clone(),
        }
    }
}

/// The source of the fresh data of the database. The version is read without
/// building the snapshot, so an unchanged source is not rebuilt on every
/// request of the manifest (review #51).
pub trait SnapshotProvider: Send + Sync {
    fn version(&self) -> Result<SnapshotVersion, SyncError>;
    fn load(&self) -> Result<SnapshotV1, SyncError>;
}

struct Inner {
    pairing: Option<PairingSession>,
    devices: Vec<DeviceRecord>,
    log: Vec<String>,
    snapshot: SnapshotData,
    /// The immutable bytes of the published version. Manifest requests never
    /// copy them (review #46, #51).
    snapshot_bytes: Arc<Vec<u8>>,
    snapshot_sha256: String,
    snapshot_version: SnapshotVersion,
    /// The moment of the last publication of the snapshot, in seconds.
    snapshot_at: u64,
    /// The moment of the last confirmed exchange with a paired device, in
    /// seconds. It is not advanced by a rebuild or by the absence of a phone
    /// (review #44) and not by a mere request: it moves only after the phone
    /// confirmed the published version of the copy it saved (R14).
    last_success_at: Option<u64>,
    /// The moment of the last authenticated request for the data (manifest or
    /// snapshot). It is not proof of delivery (R14).
    last_request_at: Option<u64>,
    /// The revision that a paired device confirmed after the publication.
    confirmed_rev: Option<i64>,
    /// The generation that the confirmed revision belongs to.
    confirmed_generation_id: Option<String>,
    created_at: String,
    endpoint: Option<(String, u16)>,
    source: Option<Arc<dyn SnapshotProvider>>,
    /// The file of the paired devices in the storage of the application.
    devices_path: Option<PathBuf>,
}

pub struct SyncState {
    server_id: String,
    identity: ServerIdentity,
    clock: Box<dyn Fn() -> u64 + Send + Sync>,
    inner: Mutex<Inner>,
    /// Serializes the rebuilds so two requests of one version do one build.
    refresh_lock: Mutex<()>,
}

impl SyncState {
    pub fn new(
        snapshot: SnapshotData,
        server_id: Option<String>,
        clock: Option<Box<dyn Fn() -> u64 + Send + Sync>>,
    ) -> Result<Self, SyncError> {
        let server_id = server_id.unwrap_or_else(|| format!("srv-{}", uuid::Uuid::new_v4()));
        let identity = ServerIdentity::generate_with_server_id(&server_id)?;
        Self::with_identity(snapshot, identity, clock)
    }

    /// Builds the state from the stored identity (review #41): the server id
    /// and the certificate stay the same after a restart and the address
    /// change, so the paired phone keeps its trust.
    pub fn with_identity(
        snapshot: SnapshotData,
        identity: ServerIdentity,
        clock: Option<Box<dyn Fn() -> u64 + Send + Sync>>,
    ) -> Result<Self, SyncError> {
        if identity.server_id.trim().is_empty() {
            return Err(SyncError::new(
                "TLS_IDENTITY",
                "В идентичности нет идентификатора сервера",
            ));
        }
        let server_id = identity.server_id.clone();
        let clock = clock.unwrap_or_else(|| {
            Box::new(|| {
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0)
            })
        });
        let now = clock();
        let created_at = iso_from_epoch(now);
        let envelope = SnapshotV1 {
            schema_version: PROTOCOL_VERSION,
            server_id: server_id.clone(),
            dataset_id: snapshot.dataset_id.clone(),
            generation_id: snapshot.generation_id.clone(),
            rev: snapshot.rev,
            created_at: created_at.clone(),
            as_of_day: snapshot.as_of_day.clone(),
            payload: snapshot.payload.clone(),
        };
        let snapshot_bytes = Arc::new(
            serde_json::to_vec(&envelope)
                .map_err(|e| SyncError::new("SNAPSHOT_ENCODE", e.to_string()))?,
        );
        let snapshot_sha256 = sha256_hex(&snapshot_bytes);
        let snapshot_version = SnapshotVersion::of(&envelope);
        Ok(SyncState {
            server_id,
            identity,
            clock,
            inner: Mutex::new(Inner {
                pairing: None,
                devices: Vec::new(),
                log: Vec::new(),
                snapshot,
                snapshot_bytes,
                snapshot_sha256,
                snapshot_version,
                snapshot_at: now,
                last_success_at: None,
                last_request_at: None,
                confirmed_rev: None,
                confirmed_generation_id: None,
                created_at,
                endpoint: None,
                source: None,
                devices_path: None,
            }),
            refresh_lock: Mutex::new(()),
        })
    }

    pub fn server_id(&self) -> &str {
        &self.server_id
    }

    pub fn pin(&self) -> &str {
        &self.identity.pin
    }

    pub fn set_endpoint(&self, host: &str, port: u16) {
        let mut inner = self.inner.lock().unwrap();
        inner.endpoint = Some((host.to_string(), port));
    }

    /// The address of the service in the local network.
    pub fn endpoint(&self) -> Option<(String, u16)> {
        self.inner.lock().unwrap().endpoint.clone()
    }

    /// The name of the computer as it is seen in the local network.
    pub fn server_name(&self) -> &str {
        &self.identity.server_name
    }

    /// The revision of the data that the service serves now.
    pub fn rev(&self) -> i64 {
        self.inner.lock().unwrap().snapshot.rev
    }

    /// Replaces the published snapshot with a fresh one. The bytes, the
    /// checksum, the version and the manifest are published together under one
    /// lock, so the client never receives parts of two versions.
    pub fn update_snapshot(&self, envelope: SnapshotV1) {
        let bytes = match serde_json::to_vec(&envelope) {
            Ok(bytes) => bytes,
            Err(_) => return,
        };
        let sha = sha256_hex(&bytes);
        let version = SnapshotVersion::of(&envelope);
        let snapshot_at = self.now();
        let data = SnapshotData {
            dataset_id: envelope.dataset_id.clone(),
            generation_id: envelope.generation_id.clone(),
            rev: envelope.rev,
            as_of_day: envelope.as_of_day.clone(),
            payload: envelope.payload.clone(),
        };
        let mut inner = self.inner.lock().unwrap();
        inner.snapshot = data;
        inner.snapshot_bytes = Arc::new(bytes);
        inner.snapshot_sha256 = sha;
        inner.snapshot_version = version;
        inner.snapshot_at = snapshot_at;
        inner.created_at = envelope.created_at.clone();
    }

    /// The version of the published snapshot.
    pub fn snapshot_version(&self) -> SnapshotVersion {
        self.inner.lock().unwrap().snapshot_version.clone()
    }

    /// The moment of the last publication of the snapshot, in seconds.
    pub fn snapshot_at(&self) -> u64 {
        self.inner.lock().unwrap().snapshot_at
    }

    /// The moment of the last confirmed exchange with a paired device.
    pub fn last_success_at(&self) -> Option<u64> {
        self.inner.lock().unwrap().last_success_at
    }

    /// The moment of the last authenticated data request (manifest or
    /// snapshot) of a paired device (R14).
    pub fn last_request_at(&self) -> Option<u64> {
        self.inner.lock().unwrap().last_request_at
    }

    /// The revision that a paired device confirmed after the publication.
    pub fn confirmed_rev(&self) -> Option<i64> {
        self.inner.lock().unwrap().confirmed_rev
    }

    /// The generation of the confirmed revision, if any.
    pub fn confirmed_generation_id(&self) -> Option<String> {
        self.inner.lock().unwrap().confirmed_generation_id.clone()
    }

    /// The confirmation of one device for the current published version, if
    /// it was already saved.
    pub fn device_confirmation(&self, device_id: &str) -> Option<(i64, String, u64)> {
        let inner = self.inner.lock().unwrap();
        inner
            .devices
            .iter()
            .find(|device| device.device_id == device_id)
            .and_then(|device| match (&device.confirmed_rev, &device.confirmed_generation_id, device.confirmed_at) {
                (Some(rev), Some(generation), Some(at)) => Some((*rev, generation.clone(), at)),
                _ => None,
            })
    }

    /// Remembers an authenticated data request. This is not a confirmed
    /// delivery: it only tells when the phone last asked for the data (R14).
    pub fn mark_request(&self, device_id: &str) {
        let now = self.now();
        let mut inner = self.inner.lock().unwrap();
        inner.last_request_at = Some(now);
        if let Some(device) = inner.devices.iter_mut().find(|device| device.device_id == device_id) {
            device.last_request_at = Some(now);
        }
    }

    /// Confirms that the device saved the copy of the published version. Only
    /// the version that is published now is accepted; a repeated confirmation
    /// of the same device is idempotent and does not move the time; a late
    /// confirmation of an older revision is refused without advancing the
    /// delivery status. The device list is written before the confirmation is
    /// reported (R14).
    pub fn confirm_delivery(
        &self,
        device_id: &str,
        generation_id: &str,
        rev: i64,
    ) -> Result<ConfirmResponse, SyncError> {
        let now = self.now();
        let (current_rev, current_generation) = {
            let inner = self.inner.lock().unwrap();
            (
                inner.snapshot_version.rev,
                inner.snapshot_version.generation_id.clone(),
            )
        };
        let previous = {
            let mut inner = self.inner.lock().unwrap();
            if generation_id != current_generation || rev != current_rev {
                let confirmed = inner.confirmed_rev;
                inner.log.push(format!(
                    "confirm_ignored device_id={device_id} reason=stale current_rev={current_rev}"
                ));
                return Ok(ConfirmResponse {
                    accepted: false,
                    confirmed_rev: confirmed,
                    current_rev,
                });
            }
            let previous_inner = (
                inner.last_success_at,
                inner.confirmed_rev,
                inner.confirmed_generation_id.clone(),
            );
            let Some(device) = inner
                .devices
                .iter_mut()
                .find(|device| device.device_id == device_id)
            else {
                return Err(SyncError::new("UNAUTHENTICATED", "Устройство не сопряжено"));
            };
            if device.confirmed_generation_id.as_deref() == Some(current_generation.as_str())
                && device.confirmed_rev == Some(current_rev)
            {
                // The same device repeats the confirmation of the same
                // version: idempotent, the status does not move.
                return Ok(ConfirmResponse {
                    accepted: true,
                    confirmed_rev: Some(current_rev),
                    current_rev,
                });
            }
            let previous_device = (
                device.confirmed_rev,
                device.confirmed_generation_id.clone(),
                device.confirmed_at,
            );
            device.confirmed_rev = Some(current_rev);
            device.confirmed_generation_id = Some(current_generation.clone());
            device.confirmed_at = Some(now);
            inner.last_success_at = Some(now);
            inner.confirmed_rev = Some(current_rev);
            inner.confirmed_generation_id = Some(current_generation.clone());
            (
                previous_device.0,
                previous_device.1,
                previous_device.2,
                previous_inner.0,
                previous_inner.1,
                previous_inner.2,
            )
        };
        if let Err(error) = self.persist_devices() {
            let mut inner = self.inner.lock().unwrap();
            if let Some(device) = inner
                .devices
                .iter_mut()
                .find(|device| device.device_id == device_id)
            {
                device.confirmed_rev = previous.0;
                device.confirmed_generation_id = previous.1.clone();
                device.confirmed_at = previous.2;
            }
            inner.last_success_at = previous.3;
            inner.confirmed_rev = previous.4;
            inner.confirmed_generation_id = previous.5;
            inner.log.push(format!(
                "confirm_failed device_id={device_id} code={}",
                error.code
            ));
            return Err(error);
        }
        self.push_log(format!(
            "device_confirmed device_id={device_id} rev={current_rev}"
        ));
        Ok(ConfirmResponse {
            accepted: true,
            confirmed_rev: Some(current_rev),
            current_rev,
        })
    }

    fn now(&self) -> u64 {
        (self.clock)()
    }

    /// Writes a diagnostic line. Callers pass only fixed event codes and
    /// non-secret identifiers: the pairing secret, the token and the private
    /// key are never logged.
    pub(crate) fn push_log(&self, line: String) {
        self.inner.lock().unwrap().log.push(line);
    }

    pub fn logs(&self) -> Vec<String> {
        self.inner.lock().unwrap().log.clone()
    }

    /// Creates a new one-time QR secret valid for 120 seconds; invalidates any previous code.
    pub fn start_pairing(&self) -> PairingView {
        let now = self.now();
        self.start_pairing_at(now)
    }

    pub fn start_pairing_at(&self, now: u64) -> PairingView {
        let (host, port) = {
            let inner = self.inner.lock().unwrap();
            inner.endpoint.clone().unwrap_or_else(|| ("127.0.0.1".to_string(), 1))
        };
        let payload = PairingPayload {
            v: PROTOCOL_VERSION,
            host,
            port,
            server_id: self.server_id.clone(),
            server_name: self.identity.server_name.clone(),
            pin: self.identity.pin.clone(),
            secret: random_token(),
        };
        let qr = payload.to_qr().expect("pairing payload serializes");
        let expires_at = now + PAIRING_TTL_SECONDS;
        let view = PairingView {
            version: PROTOCOL_VERSION,
            qr,
            server_id: self.server_id.clone(),
            host: payload.host.clone(),
            port: payload.port,
            server_name: payload.server_name.clone(),
            pin: payload.pin.clone(),
            expires_at,
            ttl_seconds: PAIRING_TTL_SECONDS,
        };
        let mut inner = self.inner.lock().unwrap();
        inner.pairing = Some(PairingSession {
            secret: payload.secret,
            expires_at,
            used: false,
        });
        inner.log.push(format!(
            "pairing_started server_id={} expires_at={} host={} port={}",
            self.server_id, expires_at, payload.host, payload.port
        ));
        view
    }

    /// One-time pairing exchange. Refuses wrong secret, reused code and expired secret.
    pub fn pair_request(&self, secret: &str, device_name: Option<&str>) -> Result<PairResponse, SyncError> {
        let now = self.now();
        let device_id = uuid::Uuid::new_v4().to_string();
        let token = random_token();
        let token_hash = sha256_hex(token.as_bytes());
        let paired_at = iso_from_epoch(now);
        {
            let mut inner = self.inner.lock().unwrap();
            let failure = match inner.pairing.as_ref() {
                None => Some(SyncError::new("PAIR_INVALID", "Код сопряжения не создан")),
                Some(session) if session.secret != secret => {
                    Some(SyncError::new("PAIR_INVALID", "Неверный код сопряжения"))
                }
                Some(session) if session.used => {
                    Some(SyncError::new("PAIR_USED", "Код сопряжения уже использован"))
                }
                Some(session) if now > session.expires_at => {
                    Some(SyncError::new("PAIR_EXPIRED", "Срок действия кода истёк"))
                }
                Some(_) => None,
            };
            if let Some(e) = failure {
                let reason = match e.code.as_str() {
                    "PAIR_USED" => "used",
                    "PAIR_EXPIRED" => "expired",
                    _ => "invalid",
                };
                inner.log.push(format!("pairing_failed reason={reason}"));
                return Err(e);
            }
            // The code is taken optimistically so a concurrent request cannot
            // use the same one; it is released if the storage write fails.
            if let Some(session) = inner.pairing.as_mut() {
                session.used = true;
            }
            inner.devices.push(DeviceRecord {
                device_id: device_id.clone(),
                token_hash,
                paired_at: paired_at.clone(),
                revoked: false,
                name: device_name.map(|s| s.to_string()),
                last_request_at: None,
                confirmed_rev: None,
                confirmed_generation_id: None,
                confirmed_at: None,
            });
        }
        if let Err(error) = self.persist_devices() {
            let mut inner = self.inner.lock().unwrap();
            inner.devices.retain(|device| device.device_id != device_id);
            if let Some(session) = inner.pairing.as_mut() {
                if session.secret == secret {
                    session.used = false;
                }
            }
            inner.log.push(format!("pairing_failed reason=storage code={}", error.code));
            return Err(error);
        }
        self.push_log(format!("device_paired device_id={device_id}"));
        Ok(PairResponse {
            device_id,
            token,
            server_id: self.server_id.clone(),
            paired_at,
        })
    }

    fn authenticate(&self, token: &str) -> Result<String, SyncError> {
        let hash = sha256_hex(token.as_bytes());
        let mut inner = self.inner.lock().unwrap();
        let found = inner.devices.iter().find(|d| d.token_hash == hash);
        match found {
            None => {
                inner.log.push("auth_failed reason=unknown_token".to_string());
                Err(SyncError::new("UNAUTHENTICATED", "Устройство не сопряжено"))
            }
            Some(device) if device.revoked => {
                let id = device.device_id.clone();
                inner.log.push(format!("auth_failed reason=revoked device_id={id}"));
                Err(SyncError::new("DEVICE_REVOKED", "Сопряжение отозвано"))
            }
            Some(device) => Ok(device.device_id.clone()),
        }
    }

    /// Revokes the device in memory and confirms the result only after the
    /// device list is written to the storage (review #45). The in-memory ban
    /// stays active when the write fails, so the device is refused right away;
    /// the error is returned instead of a false confirmation, and a repeated
    /// call writes the list again once the storage is available.
    pub fn revoke_device_checked(&self, device_id: &str) -> Result<bool, SyncError> {
        let mut inner = self.inner.lock().unwrap();
        let Some(device) = inner.devices.iter_mut().find(|d| d.device_id == device_id) else {
            return Ok(false);
        };
        let was_revoked = device.revoked;
        device.revoked = true;
        if !was_revoked {
            inner.log.push(format!("device_revoked device_id={device_id}"));
        }
        drop(inner);
        if let Err(error) = self.persist_devices() {
            self.push_log(format!("device_revoke_failed code={}", error.code));
            return Err(error);
        }
        Ok(true)
    }

    pub fn revoke_device(&self, device_id: &str) -> bool {
        self.revoke_device_checked(device_id).unwrap_or(false)
    }

    pub fn devices(&self) -> Vec<DeviceSummary> {
        let inner = self.inner.lock().unwrap();
        inner
            .devices
            .iter()
            .map(|d| DeviceSummary {
                device_id: d.device_id.clone(),
                server_id: self.server_id.clone(),
                paired_at: d.paired_at.clone(),
            })
            .collect()
    }

    fn manifest_of_inner(&self, inner: &Inner) -> ManifestV1 {
        ManifestV1 {
            schema_version: PROTOCOL_VERSION,
            server_id: self.server_id.clone(),
            dataset_id: inner.snapshot_version.dataset_id.clone(),
            generation_id: inner.snapshot_version.generation_id.clone(),
            rev: inner.snapshot_version.rev,
            created_at: inner.created_at.clone(),
            size: inner.snapshot_bytes.len() as u64,
            sha256: inner.snapshot_sha256.clone(),
        }
    }

    /// The manifest of the published version without copying the snapshot
    /// bytes (review #51).
    pub fn manifest(&self) -> ManifestV1 {
        let inner = self.inner.lock().unwrap();
        self.manifest_of_inner(&inner)
    }

    /// The manifest and the payload of one revision: they are read under one
    /// lock, so the client never receives parts of two revisions.
    pub fn manifest_with_bytes(&self) -> (ManifestV1, Vec<u8>) {
        let inner = self.inner.lock().unwrap();
        (
            self.manifest_of_inner(&inner),
            (*inner.snapshot_bytes).clone(),
        )
    }

    /// The manifest and the immutable bytes of the published version for the
    /// requested revision/generation/day. When the requested version is no
    /// longer published, the client receives an explicit error instead of the
    /// bytes of another version.
    pub fn snapshot_pair(
        &self,
        requested_rev: Option<i64>,
        requested_generation: Option<&str>,
        requested_day: Option<&str>,
    ) -> Result<(ManifestV1, Arc<Vec<u8>>), SyncError> {
        let inner = self.inner.lock().unwrap();
        if let Some(rev) = requested_rev {
            if rev != inner.snapshot_version.rev {
                return Err(SyncError::new("STALE_REVISION", "Ревизия снимка изменилась"));
            }
        }
        if let Some(generation) = requested_generation {
            if generation != inner.snapshot_version.generation_id {
                return Err(SyncError::new(
                    "SNAPSHOT_VERSION_CHANGED",
                    "Поколение данных изменилось, запросите новый манифест",
                ));
            }
        }
        if let Some(day) = requested_day {
            if day != inner.snapshot_version.as_of_day {
                return Err(SyncError::new(
                    "SNAPSHOT_VERSION_CHANGED",
                    "Рабочий день снимка изменился, запросите новый манифест",
                ));
            }
        }
        Ok((
            self.manifest_of_inner(&inner),
            Arc::clone(&inner.snapshot_bytes),
        ))
    }

    /// The file of the paired devices. The devices survive a restart of the
    /// application, so a revoked device stays revoked.
    pub fn set_devices_path(&self, path: PathBuf) {
        let stored = crate::sync::devices::load_devices(Some(&path));
        let mut inner = self.inner.lock().unwrap();
        for device in stored {
            if !inner.devices.iter().any(|item| item.device_id == device.device_id) {
                inner.devices.push(DeviceRecord {
                    device_id: device.device_id,
                    token_hash: device.token_hash,
                    paired_at: device.paired_at,
                    revoked: device.revoked,
                    name: device.name,
                    last_request_at: device.last_request_at,
                    confirmed_rev: device.confirmed_rev,
                    confirmed_generation_id: device.confirmed_generation_id,
                    confirmed_at: device.confirmed_at,
                });
            }
        }
        inner.devices_path = Some(path);
    }

    /// Writes the paired devices into the storage of the application. The
    /// error is returned to the caller: a failed write must not look like a
    /// successful revocation or pairing.
    fn persist_devices(&self) -> Result<(), SyncError> {
        let (path, devices) = {
            let inner = self.inner.lock().unwrap();
            let Some(path) = inner.devices_path.clone() else { return Ok(()) };
            let devices: Vec<crate::sync::devices::StoredDevice> = inner
                .devices
                .iter()
                .map(|device| crate::sync::devices::StoredDevice {
                    device_id: device.device_id.clone(),
                    token_hash: device.token_hash.clone(),
                    paired_at: device.paired_at.clone(),
                    revoked: device.revoked,
                    name: device.name.clone(),
                    last_request_at: device.last_request_at,
                    confirmed_rev: device.confirmed_rev,
                    confirmed_generation_id: device.confirmed_generation_id.clone(),
                    confirmed_at: device.confirmed_at,
                })
                .collect();
            (path, devices)
        };
        crate::sync::devices::save_devices(Some(&path), &devices)
    }

    /// The source of the fresh data of the database. The version is read
    /// before every manifest; the snapshot is built only when the version
    /// changed (review #51).
    pub fn set_snapshot_source(&self, source: Arc<dyn SnapshotProvider>) {
        let mut inner = self.inner.lock().unwrap();
        inner.source = Some(source);
    }

    /// Reads the version of the source and rebuilds the immutable snapshot
    /// only when the version changed. Returns `Ok(true)` when the snapshot was
    /// rebuilt. A read failure is logged and returned to the caller; the last
    /// published version stays in place and the exchange time is not advanced
    /// (review #44).
    pub fn refresh_snapshot(&self) -> Result<bool, SyncError> {
        // The source is taken out of the lock: the read of the database does
        // not block the log and the other requests.
        let source = {
            let inner = self.inner.lock().unwrap();
            match inner.source.clone() {
                Some(source) => source,
                None => return Ok(false),
            }
        };
        let _guard = self
            .refresh_lock
            .lock()
            .map_err(|_| SyncError::new("SYNC_LOCKED", "Синхронизация недоступна"))?;
        let version = match source.version() {
            Ok(version) => version,
            Err(error) => {
                self.push_log(format!("snapshot_refresh_failed code={}", error.code));
                return Err(error);
            }
        };
        {
            let inner = self.inner.lock().unwrap();
            if inner.snapshot_version == version {
                // The same generation, revision and working day: the
                // published bytes and created_at stay immutable.
                return Ok(false);
            }
        }
        let snapshot = match source.load() {
            Ok(snapshot) => snapshot,
            Err(error) => {
                self.push_log(format!("snapshot_refresh_failed code={}", error.code));
                return Err(error);
            }
        };
        self.update_snapshot(snapshot);
        Ok(true)
    }

    pub fn snapshot_bytes(&self) -> Vec<u8> {
        (*self.inner.lock().unwrap().snapshot_bytes).clone()
    }

    /// Starts the LAN HTTPS server on the given bind address (e.g. "127.0.0.1:0").
    pub fn start_server(self: &Arc<Self>, bind: &str) -> Result<SyncServer, SyncError> {
        let listener = TcpListener::bind(bind).map_err(|e| SyncError::new("SERVER_BIND", format!("Не удалось открыть порт: {e}")))?;
        listener
            .set_nonblocking(true)
            .map_err(|e| SyncError::new("SERVER_BIND", e.to_string()))?;
        let addr = listener.local_addr().map_err(|e| SyncError::new("SERVER_BIND", e.to_string()))?;
        let config = self.identity.server_config()?;
        let stop = Arc::new(AtomicBool::new(false));
        let stop_thread = Arc::clone(&stop);
        let state = Arc::clone(self);
        let handle = thread::spawn(move || {
            while !stop_thread.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((tcp, _peer)) => {
                        let _ = tcp.set_nonblocking(false);
                        let _ = tcp.set_read_timeout(Some(Duration::from_secs(5)));
                        let _ = tcp.set_write_timeout(Some(Duration::from_secs(5)));
                        let state_conn = Arc::clone(&state);
                        let config_conn = Arc::clone(&config);
                        thread::spawn(move || {
                            handle_connection(tcp, config_conn, state_conn);
                        });
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(5));
                    }
                    Err(_) => break,
                }
            }
        });
        Ok(SyncServer {
            addr,
            stop,
            handle: Some(handle),
        })
    }
}

pub struct SyncServer {
    pub addr: SocketAddr,
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl SyncServer {
    pub fn stop(mut self) {
        self.shutdown();
    }

    fn shutdown(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

impl Drop for SyncServer {
    fn drop(&mut self) {
        self.shutdown();
    }
}

struct HttpRequest {
    method: String,
    path: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

/// The body of the answer. The snapshot is shared without copying its bytes.
enum ResponseBody {
    Owned(Vec<u8>),
    Shared(Arc<Vec<u8>>),
}

impl ResponseBody {
    fn len(&self) -> usize {
        match self {
            ResponseBody::Owned(bytes) => bytes.len(),
            ResponseBody::Shared(bytes) => bytes.len(),
        }
    }

    fn as_slice(&self) -> &[u8] {
        match self {
            ResponseBody::Owned(bytes) => bytes.as_slice(),
            ResponseBody::Shared(bytes) => bytes.as_slice(),
        }
    }
}

fn handle_connection(tcp: TcpStream, config: Arc<rustls::ServerConfig>, state: Arc<SyncState>) {
    let conn = match ServerConnection::new(config) {
        Ok(c) => c,
        Err(_) => return,
    };
    let mut tls = StreamOwned::new(conn, tcp);
    let request = match read_request(&mut tls) {
        Ok(Some(req)) => req,
        Ok(None) => return,
        Err(_) => {
            state.push_log("connection_rejected_tls_required".to_string());
            return;
        }
    };
    let (status, body) = route(&state, &request);
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        404 => "Not Found",
        409 => "Conflict",
        _ => "Error",
    };
    let header = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = tls.write_all(header.as_bytes());
    let _ = tls.write_all(body.as_slice());
    let _ = tls.flush();
    tls.conn.send_close_notify();
    let _ = tls.flush();
}

fn status_for(code: &str) -> u16 {
    match code {
        "PAIR_INVALID" | "PAIR_USED" | "PAIR_EXPIRED" | "UNAUTHENTICATED" | "DEVICE_REVOKED" => 401,
        "INVALID_REQUEST" => 400,
        "STALE_REVISION" | "SNAPSHOT_VERSION_CHANGED" => 409,
        _ => 500,
    }
}

fn error_body(error: &SyncError) -> Vec<u8> {
    serde_json::to_vec(error).unwrap_or_else(|_| "{\"code\":\"INTERNAL\",\"message\":\"Ошибка\",\"retryable\":false}".as_bytes().to_vec())
}

fn query_param<'a>(query: Option<&'a str>, name: &str) -> Option<&'a str> {
    query.and_then(|q| {
        q.split('&')
            .find_map(|pair| pair.strip_prefix(name).and_then(|rest| rest.strip_prefix('=')))
            .filter(|value| !value.is_empty())
    })
}

fn route(state: &SyncState, request: &HttpRequest) -> (u16, ResponseBody) {
    let (path, query) = match request.path.split_once('?') {
        Some((p, q)) => (p, Some(q)),
        None => (request.path.as_str(), None),
    };
    match (request.method.as_str(), path) {
        ("POST", "/v1/pair") => {
            let parsed: Value = match serde_json::from_slice(&request.body) {
                Ok(v) => v,
                Err(_) => {
                    let err = SyncError::new("INVALID_REQUEST", "Некорректный запрос сопряжения");
                    state.push_log("http route=/v1/pair status=400".to_string());
                    return (400, ResponseBody::Owned(error_body(&err)));
                }
            };
            let secret = parsed.get("secret").and_then(Value::as_str).unwrap_or("");
            let device_name = parsed.get("deviceName").and_then(Value::as_str);
            match state.pair_request(secret, device_name) {
                Ok(resp) => {
                    state.push_log(format!("http route=/v1/pair status=200 device_id={}", resp.device_id));
                    (200, ResponseBody::Owned(serde_json::to_vec(&resp).unwrap_or_default()))
                }
                Err(err) => {
                    let status = status_for(&err.code);
                    state.push_log(format!("http route=/v1/pair status={status}"));
                    (status, ResponseBody::Owned(error_body(&err)))
                }
            }
        }
        ("GET", "/v1/manifest") => with_auth(state, request, "/v1/manifest", |device_id| {
            // The manifest always shows the current published version. A new
            // snapshot is built only when the version of the source changed.
            if let Err(err) = state.refresh_snapshot() {
                let status = status_for(&err.code);
                state.push_log(format!("http route=/v1/manifest status={status}"));
                return (status, ResponseBody::Owned(error_body(&err)));
            }
            let manifest = state.manifest();
            state.mark_request(device_id);
            state.push_log(format!("http route=/v1/manifest status=200 device_id={device_id}"));
            (
                200,
                ResponseBody::Owned(serde_json::to_vec(&manifest).unwrap_or_default()),
            )
        }),
        ("GET", "/v1/snapshot") => with_auth(state, request, "/v1/snapshot", |device_id| {
            let requested_rev = query_param(query, "rev").and_then(|v| v.parse::<i64>().ok());
            let requested_generation = query_param(query, "generation");
            let requested_day = query_param(query, "day");
            match state.snapshot_pair(requested_rev, requested_generation, requested_day) {
                Ok((_manifest, body)) => {
                    state.mark_request(device_id);
                    state.push_log(format!("http route=/v1/snapshot status=200 device_id={device_id}"));
                    (200, ResponseBody::Shared(body))
                }
                Err(err) => {
                    let status = status_for(&err.code);
                    state.push_log(format!("http route=/v1/snapshot status={status} device_id={device_id}"));
                    (status, ResponseBody::Owned(error_body(&err)))
                }
            }
        }),
        ("POST", "/v1/confirm") => with_auth(state, request, "/v1/confirm", |device_id| {
            let parsed: Value = match serde_json::from_slice(&request.body) {
                Ok(value) => value,
                Err(_) => {
                    let err = SyncError::new("INVALID_REQUEST", "Некорректное подтверждение доставки");
                    state.push_log("http route=/v1/confirm status=400".to_string());
                    return (400, ResponseBody::Owned(error_body(&err)));
                }
            };
            let generation = parsed.get("generationId").and_then(Value::as_str).unwrap_or("");
            let rev = parsed.get("rev").and_then(Value::as_i64);
            let Some(rev) = rev.filter(|_| !generation.is_empty()) else {
                let err = SyncError::new("INVALID_REQUEST", "В подтверждении нет версии копии");
                state.push_log(format!(
                    "http route=/v1/confirm status=400 device_id={device_id}"
                ));
                return (400, ResponseBody::Owned(error_body(&err)));
            };
            match state.confirm_delivery(device_id, generation, rev) {
                Ok(response) => {
                    state.push_log(format!(
                        "http route=/v1/confirm status=200 device_id={device_id} accepted={}",
                        response.accepted
                    ));
                    (
                        200,
                        ResponseBody::Owned(serde_json::to_vec(&response).unwrap_or_default()),
                    )
                }
                Err(err) => {
                    let status = status_for(&err.code);
                    state.push_log(format!(
                        "http route=/v1/confirm status={status} device_id={device_id}"
                    ));
                    (status, ResponseBody::Owned(error_body(&err)))
                }
            }
        }),
        _ => {
            let err = SyncError::new("NOT_FOUND", "Маршрут не найден");
            state.push_log(format!("http route={} status=404", request.path));
            (404, ResponseBody::Owned(error_body(&err)))
        }
    }
}

fn with_auth(
    state: &SyncState,
    request: &HttpRequest,
    route_name: &str,
    handler: impl FnOnce(&str) -> (u16, ResponseBody),
) -> (u16, ResponseBody) {
    let token = request
        .headers
        .iter()
        .find(|(k, _)| k == "authorization")
        .and_then(|(_, v)| v.strip_prefix("Bearer ").or_else(|| v.strip_prefix("bearer ")))
        .map(|t| t.trim())
        .filter(|t| !t.is_empty());
    match token {
        Some(token) => match state.authenticate(token) {
            Ok(device_id) => handler(&device_id),
            Err(err) => {
                let status = status_for(&err.code);
                state.push_log(format!("http route={route_name} status={status}"));
                (status, ResponseBody::Owned(error_body(&err)))
            }
        },
        None => {
            let err = SyncError::new("UNAUTHENTICATED", "Требуется сопряжённое устройство");
            state.push_log(format!("http route={route_name} status=401"));
            (401, ResponseBody::Owned(error_body(&err)))
        }
    }
}

fn read_request(stream: &mut impl Read) -> Result<Option<HttpRequest>, SyncError> {
    let mut buf: Vec<u8> = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    let header_end;
    loop {
        if let Some(pos) = find_header_end(&buf) {
            header_end = pos;
            break;
        }
        match stream.read(&mut chunk) {
            Ok(0) => return Ok(None),
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
            Err(e) => return Err(SyncError::new("TLS_FAILED", e.to_string())),
        }
        if buf.len() > 64 * 1024 {
            return Err(SyncError::new("INVALID_REQUEST", "Слишком большой запрос"));
        }
    }
    let head = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let mut lines = head.split("\r\n");
    let first = lines.next().unwrap_or("");
    let mut parts = first.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let path = parts.next().unwrap_or("").to_string();
    let mut headers = Vec::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.push((k.trim().to_ascii_lowercase(), v.trim().to_string()));
        }
    }
    let content_length = headers
        .iter()
        .find(|(k, _)| k == "content-length")
        .and_then(|(_, v)| v.parse::<usize>().ok())
        .unwrap_or(0);
    let body_start = header_end + 4;
    let mut body = buf[body_start..].to_vec();
    while body.len() < content_length {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => body.extend_from_slice(&chunk[..n]),
            Err(e) => return Err(SyncError::new("TLS_FAILED", e.to_string())),
        }
    }
    body.truncate(content_length);
    Ok(Some(HttpRequest {
        method,
        path,
        headers,
        body,
    }))
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

// ---------- client side (used by native iOS adapter and tests) ----------

struct HttpResponse {
    status: u16,
    body: Vec<u8>,
}

fn parse_response(raw: &[u8]) -> Result<HttpResponse, SyncError> {
    let header_end = find_header_end(raw).ok_or_else(|| SyncError::new("INVALID_RESPONSE", "Сервер вернул некорректный ответ"))?;
    let head = String::from_utf8_lossy(&raw[..header_end]).to_string();
    let mut lines = head.split("\r\n");
    let status_line = lines.next().unwrap_or("");
    let status = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or_else(|| SyncError::new("INVALID_RESPONSE", "Сервер вернул некорректный статус"))?;
    Ok(HttpResponse {
        status,
        body: raw[header_end + 4..].to_vec(),
    })
}

fn http_request(
    payload: &PairingPayload,
    method: &str,
    path: &str,
    bearer: Option<&str>,
    body: Option<&str>,
) -> Result<HttpResponse, SyncError> {
    let config = pinned_client_config(&payload.pin, &payload.server_name)?;
    // A bounded connect wait: an unreachable old address must not hold the
    // background transfer for the default OS timeout (R13, R25).
    let address = (payload.host.as_str(), payload.port)
        .to_socket_addrs()
        .map_err(|e| SyncError::retryable("NETWORK_ERROR", format!("Сервер недоступен: {e}")))?
        .next()
        .ok_or_else(|| SyncError::retryable("NETWORK_ERROR", "Адрес сервера не найден"))?;
    let tcp = TcpStream::connect_timeout(&address, Duration::from_secs(2)).map_err(|e| {
        SyncError::retryable("NETWORK_ERROR", format!("Сервер недоступен: {e}"))
    })?;
    let _ = tcp.set_read_timeout(Some(Duration::from_secs(8)));
    let _ = tcp.set_write_timeout(Some(Duration::from_secs(8)));
    let server_name = ServerName::try_from(payload.server_name.clone())
        .map_err(|_| SyncError::new("TLS_FAILED", "Некорректное имя сервера"))?;
    let conn = ClientConnection::new(config, server_name)
        .map_err(|e| SyncError::new("TLS_FAILED", format!("Ошибка TLS: {e}")))?;
    let mut tls = StreamOwned::new(conn, tcp);
    let mut request = format!(
        "{method} {path} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n",
        payload.server_name
    );
    if let Some(token) = bearer {
        request.push_str(&format!("Authorization: Bearer {token}\r\n"));
    }
    if let Some(body) = body {
        request.push_str("Content-Type: application/json\r\n");
        request.push_str(&format!("Content-Length: {}\r\n", body.len()));
    }
    request.push_str("\r\n");
    if let Some(body) = body {
        request.push_str(body);
    }
    tls.write_all(request.as_bytes())
        .map_err(|e| SyncError::new("TLS_FAILED", format!("Не удалось установить защищённое соединение: {e}")))?;
    tls.flush()
        .map_err(|e| SyncError::new("TLS_FAILED", format!("Не удалось установить защищённое соединение: {e}")))?;
    let mut raw = Vec::new();
    tls.read_to_end(&mut raw)
        .map_err(|e| SyncError::new("TLS_FAILED", format!("Защищённое соединение прервано: {e}")))?;
    parse_response(&raw)
}

fn error_from_response(resp: HttpResponse) -> SyncError {
    if let Ok(err) = serde_json::from_slice::<SyncError>(&resp.body) {
        return err;
    }
    SyncError::new("HTTP_ERROR", format!("Сервер вернул статус {}", resp.status))
}

pub fn fetch_manifest(payload: &PairingPayload, token: Option<&str>) -> Result<ManifestV1, SyncError> {
    let resp = http_request(payload, "GET", "/v1/manifest", token, None)?;
    if resp.status != 200 {
        return Err(error_from_response(resp));
    }
    serde_json::from_slice(&resp.body)
        .map_err(|_| SyncError::new("INVALID_RESPONSE", "Некорректный манифест сервера"))
}

pub fn fetch_snapshot_bytes(payload: &PairingPayload, token: Option<&str>, rev: i64) -> Result<Vec<u8>, SyncError> {
    fetch_snapshot_version(payload, token, rev, None, None)
}

fn fetch_snapshot_version(
    payload: &PairingPayload,
    token: Option<&str>,
    rev: i64,
    generation: Option<&str>,
    day: Option<&str>,
) -> Result<Vec<u8>, SyncError> {
    let mut path = format!("/v1/snapshot?rev={rev}");
    if let Some(generation) = generation {
        path.push_str(&format!("&generation={generation}"));
    }
    if let Some(day) = day {
        path.push_str(&format!("&day={day}"));
    }
    let resp = http_request(payload, "GET", &path, token, None)?;
    if resp.status != 200 {
        return Err(error_from_response(resp));
    }
    Ok(resp.body)
}

#[derive(Debug, Clone)]
pub struct PairedDevice {
    pub summary: DeviceSummary,
    pub payload: PairingPayload,
    token: String,
}

impl PairedDevice {
    /// Restores the paired device from the stored session of the phone: the
    /// one-time secret is not kept, only the token, the pinned identity and
    /// the address of the computer (review #06).
    pub fn from_stored(summary: DeviceSummary, payload: PairingPayload, token: String) -> PairedDevice {
        PairedDevice {
            summary,
            payload: PairingPayload {
                secret: String::new(),
                ..payload
            },
            token,
        }
    }

    /// The token of the paired device for the OS secret storage. It is never
    /// returned to the interface.
    pub fn session_token(&self) -> &str {
        &self.token
    }

    /// Uses a new transport address with the same stored token and pin when
    /// the computer changes its address in the local network. The trusted
    /// identity and the device token stay the same.
    pub fn at_address(&self, host: String, port: u16) -> PairedDevice {
        PairedDevice {
            summary: self.summary.clone(),
            payload: PairingPayload {
                host,
                port,
                ..self.payload.clone()
            },
            token: self.token.clone(),
        }
    }

    pub fn manifest(&self) -> Result<ManifestV1, SyncError> {
        fetch_manifest(&self.payload, Some(&self.token))
    }

    pub fn snapshot(&self, rev: i64) -> Result<Vec<u8>, SyncError> {
        fetch_snapshot_bytes(&self.payload, Some(&self.token), rev)
    }

    /// Downloads the snapshot of the exact version described by the manifest.
    /// Another generation or working day of the same revision is refused with
    /// `SNAPSHOT_VERSION_CHANGED`, so the client requests a new manifest.
    pub fn snapshot_of(&self, manifest: &ManifestV1) -> Result<Vec<u8>, SyncError> {
        fetch_snapshot_version(
            &self.payload,
            Some(&self.token),
            manifest.rev,
            Some(&manifest.generation_id),
            None,
        )
    }

    /// Confirms to the computer that this device saved the copy of the
    /// published version (R14). Only the version of the successfully
    /// published copy is sent; the computer refuses an older revision.
    pub fn confirm(&self, generation_id: &str, rev: i64) -> Result<ConfirmResponse, SyncError> {
        let body = json!({ "generationId": generation_id, "rev": rev }).to_string();
        let resp = http_request(
            &self.payload,
            "POST",
            "/v1/confirm",
            Some(&self.token),
            Some(&body),
        )?;
        if resp.status != 200 {
            return Err(error_from_response(resp));
        }
        serde_json::from_slice(&resp.body)
            .map_err(|_| SyncError::new("INVALID_RESPONSE", "Некорректный ответ подтверждения"))
    }

    /// Downloads manifest and the matching snapshot, verifying size, checksum and identity.
    pub fn fetch_verified_snapshot(&self) -> Result<SnapshotV1, SyncError> {
        let manifest = self.manifest()?;
        let raw = self.snapshot_of(&manifest)?;
        if raw.len() as u64 != manifest.size || sha256_hex(&raw) != manifest.sha256 {
            return Err(SyncError::new("SNAPSHOT_MISMATCH", "Контрольная сумма снимка не совпадает"));
        }
        let snapshot: SnapshotV1 = serde_json::from_slice(&raw)
            .map_err(|_| SyncError::new("INVALID_RESPONSE", "Некорректный снимок сервера"))?;
        if snapshot.schema_version != PROTOCOL_VERSION
            || snapshot.server_id != manifest.server_id
            || snapshot.dataset_id != manifest.dataset_id
            || snapshot.generation_id != manifest.generation_id
            || snapshot.rev != manifest.rev
        {
            return Err(SyncError::new("SNAPSHOT_MISMATCH", "Снимок не соответствует манифесту"));
        }
        Ok(snapshot)
    }
}

/// Native iOS pairing: parses QR, verifies the address and TLS pin, exchanges the one-time secret.
pub fn pair_device(qr: &str, expected_server_id: Option<&str>) -> Result<PairedDevice, SyncError> {
    let payload = PairingPayload::parse_qr(qr)?;
    if let Some(expected) = expected_server_id {
        if expected != payload.server_id {
            return Err(SyncError::new("SERVER_MISMATCH", "QR-код относится к другому компьютеру"));
        }
    }
    let body = json!({ "secret": payload.secret, "deviceName": Value::Null }).to_string();
    let resp = http_request(&payload, "POST", "/v1/pair", None, Some(&body))?;
    if resp.status != 200 {
        return Err(error_from_response(resp));
    }
    let parsed: PairResponse = serde_json::from_slice(&resp.body)
        .map_err(|_| SyncError::new("INVALID_RESPONSE", "Некорректный ответ сопряжения"))?;
    Ok(PairedDevice {
        summary: DeviceSummary {
            device_id: parsed.device_id,
            server_id: parsed.server_id,
            paired_at: parsed.paired_at,
        },
        payload,
        token: parsed.token,
    })
}
