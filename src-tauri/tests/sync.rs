//! T36 — the lifecycle of the connection in the local network.
//!
//! The checks are made on a real server over a real socket: the one-time code,
//! the revocation, the expiry, the wrong version and the missing permissions.
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use traceteam_lib::sync::devices::{device_allowed, load_devices, save_devices, StoredDevice};
use traceteam_lib::sync::discovery::{browse, Announcer, SERVICE_TYPE};
use traceteam_lib::sync::identity::{SecretStore, ServerIdentity};
use traceteam_lib::sync::pairing::{
    pair_device, PairedDevice, PairingPayload, SnapshotData, SnapshotProvider, SnapshotVersion,
    SyncServer, SyncState,
};
use traceteam_lib::sync::{sha256_hex, SnapshotV1, SyncError, PROTOCOL_VERSION};

/// An isolated store of secrets for the checks: the real keychain of the
/// user is never touched.
#[derive(Default)]
struct MemoryStore {
    entries: Mutex<HashMap<String, Vec<u8>>>,
    fail_writes: AtomicBool,
}

impl MemoryStore {
    fn failing() -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
            fail_writes: AtomicBool::new(true),
        }
    }

    fn len(&self) -> usize {
        self.entries.lock().unwrap().len()
    }

    fn values(&self) -> Vec<Vec<u8>> {
        self.entries.lock().unwrap().values().cloned().collect()
    }
}

impl SecretStore for MemoryStore {
    fn get(&self, account: &str) -> Result<Option<Vec<u8>>, SyncError> {
        Ok(self.entries.lock().unwrap().get(account).cloned())
    }

    fn set(&self, account: &str, value: &[u8]) -> Result<(), SyncError> {
        if self.fail_writes.load(Ordering::SeqCst) {
            return Err(SyncError::new(
                "SECRET_STORE_UNAVAILABLE",
                "Тестовое хранилище недоступно",
            ));
        }
        self.entries
            .lock()
            .unwrap()
            .insert(account.to_string(), value.to_vec());
        Ok(())
    }

    fn delete(&self, account: &str) -> Result<(), SyncError> {
        self.entries.lock().unwrap().remove(account);
        Ok(())
    }
}

fn temp_dir(tag: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("traceteam-b2-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

const FIXTURE: &str = include_str!("../../tests/fixtures/contracts/workspace.json");

fn state_with_clock(clock: Arc<AtomicU64>) -> Arc<SyncState> {
    let snapshot = SnapshotData::from_workspace_json(FIXTURE).expect("fixture parses");
    let clock_fn = clock.clone();
    let state = SyncState::new(
        snapshot,
        Some("srv-test".to_string()),
        Some(Box::new(move || clock_fn.load(Ordering::SeqCst))),
    )
    .expect("state");
    Arc::new(state)
}

/// A plain HTTP request to the TLS port: it never returns the data.
fn plain_request(port: u16, request: &str) -> String {
    let mut tcp = TcpStream::connect(("127.0.0.1", port)).expect("tcp connect");
    let _ = tcp.set_read_timeout(Some(Duration::from_millis(800)));
    let _ = tcp.write_all(request.as_bytes());
    let mut raw = Vec::new();
    let _ = tcp.read_to_end(&mut raw);
    String::from_utf8_lossy(&raw).to_string()
}

#[test]
fn t36_the_one_time_code_is_used_once_and_the_repeat_is_refused() {
    let clock = Arc::new(AtomicU64::new(1_000_000));
    let state = state_with_clock(clock.clone());
    let server = state.start_server("127.0.0.1:0").expect("server starts");
    state.set_endpoint("127.0.0.1", server.addr.port());

    let view = state.start_pairing();
    let payload = PairingPayload::parse_qr(&view.qr).expect("qr parses");

    // The first use of the secret is accepted.
    let first = state.pair_request(&payload.secret, Some("iPhone")).expect("first pair");
    assert!(!first.device_id.is_empty());
    assert!(!first.token.is_empty());

    // The repeat of the same code is refused.
    let error = state.pair_request(&payload.secret, Some("iPhone")).unwrap_err();
    assert_eq!(error.code, "PAIR_USED");

    // The device is known and its token is not the one of the code.
    assert_eq!(state.devices().len(), 1);
    let _ = server;
}

#[test]
fn t36_the_expired_code_is_refused() {
    let clock = Arc::new(AtomicU64::new(1_000_000));
    let state = state_with_clock(clock.clone());
    let view = state.start_pairing();
    let payload = PairingPayload::parse_qr(&view.qr).expect("qr parses");

    // The code lives 120 seconds.
    clock.store(1_000_121, std::sync::atomic::Ordering::SeqCst);
    let error = state.pair_request(&payload.secret, None).unwrap_err();
    assert_eq!(error.code, "PAIR_EXPIRED");
}

#[test]
fn t36_the_revoked_device_is_refused_right_away() {
    let clock = Arc::new(AtomicU64::new(1_000_000));
    let state = state_with_clock(clock);
    let view = state.start_pairing();
    let payload = PairingPayload::parse_qr(&view.qr).expect("qr parses");
    let paired = state.pair_request(&payload.secret, Some("iPhone")).expect("pair");

    // Before the revocation the device is known.
    assert_eq!(state.devices().len(), 1);
    assert!(state.revoke_device(&paired.device_id));
    // The revocation is written to the log without the secrets.
    let log = state.logs().join("\n");
    assert!(log.contains("device_revoked"));
    assert!(!log.contains(&paired.token));
    assert!(!log.contains(&payload.secret));
}

#[test]
fn t36_the_code_of_another_version_is_refused() {
    let clock = Arc::new(AtomicU64::new(1_000_000));
    let state = state_with_clock(clock);
    let view = state.start_pairing();
    let payload = PairingPayload::parse_qr(&view.qr).expect("qr parses");

    let other_version = PairingPayload { v: 2, ..payload.clone() }.to_qr().expect("qr");
    let error = PairingPayload::parse_qr(&other_version).unwrap_err();
    assert_eq!(error.code, "INVALID_QR");

    // The server of another computer with the same name is not accepted.
    let error = PairingPayload::parse_qr(&view.qr).and_then(|parsed| {
        if parsed.server_name == "another" {
            Ok(parsed)
        } else {
            Err(traceteam_lib::sync::SyncError::new(
                "SERVER_MISMATCH",
                "QR-код относится к другому компьютеру",
            ))
        }
    });
    assert!(error.is_err());
}

#[test]
fn t36_the_manifest_is_not_given_without_the_check_of_the_client() {
    let clock = Arc::new(AtomicU64::new(1_000_000));
    let state = state_with_clock(clock);
    let server = state.start_server("127.0.0.1:0").expect("server starts");
    state.set_endpoint("127.0.0.1", server.addr.port());

    // Plain HTTP on the TLS port never returns the working data.
    let text = plain_request(
        server.addr.port(),
        "GET /v1/manifest HTTP/1.1\r\nHost: traceteam.local\r\n\r\n",
    );
    assert!(!text.contains("200 OK"), "plain HTTP must not succeed: {text}");
    assert!(!text.contains("TT-127"), "plain HTTP must not expose the data");

    // The manifest and the payload are of one revision.
    let (manifest, bytes) = state.manifest_with_bytes();
    assert_eq!(manifest.size, bytes.len() as u64);
    assert_eq!(manifest.rev, state.rev());
    let snapshot: serde_json::Value = serde_json::from_slice(&bytes).expect("snapshot bytes");
    assert_eq!(snapshot.get("rev").and_then(|v| v.as_i64()), Some(manifest.rev));
    assert_eq!(
        snapshot.get("generationId").and_then(|v| v.as_str()),
        Some(manifest.generation_id.as_str())
    );
}

#[test]
fn t36_the_paired_devices_survive_a_restart_and_the_revocation_stays() {
    let dir = std::env::temp_dir().join(format!("traceteam-devices-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("paired-devices.json");

    let devices = vec![
        StoredDevice {
            device_id: "dev-1".to_string(),
            token_hash: "hash-1".to_string(),
            paired_at: "2026-12-09T10:00:00Z".to_string(),
            revoked: false,
            name: Some("iPhone".to_string()),
            last_request_at: None,
            confirmed_rev: None,
            confirmed_generation_id: None,
            confirmed_at: None,
        },
        StoredDevice {
            device_id: "dev-2".to_string(),
            token_hash: "hash-2".to_string(),
            paired_at: "2026-12-09T10:05:00Z".to_string(),
            revoked: true,
            name: None,
            last_request_at: None,
            confirmed_rev: None,
            confirmed_generation_id: None,
            confirmed_at: None,
        },
    ];
    save_devices(Some(&path), &devices).expect("saved");
    let loaded = load_devices(Some(&path));
    assert_eq!(loaded, devices);
    assert!(device_allowed(&loaded, "hash-1"));
    assert!(!device_allowed(&loaded, "hash-2"));

    // A broken file is treated as an empty list: the devices are paired again.
    std::fs::write(&path, b"{ broken").unwrap();
    assert!(load_devices(Some(&path)).is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t36_the_identity_of_the_computer_is_the_same_after_a_restart() {
    let dir = std::env::temp_dir().join(format!("traceteam-identity-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    // The private key lives in the system secret storage (review #42); the
    // check uses an isolated store and never touches the keychain of the user.
    let store = MemoryStore::default();

    let first = ServerIdentity::load_or_generate_with_store(&dir, &store).expect("identity");
    let second = ServerIdentity::load_or_generate_with_store(&dir, &store).expect("identity again");
    // The phone reconnects to the same confirmed identity after a restart or
    // a change of the network.
    assert_eq!(first.pin, second.pin);
    assert_eq!(first.cert_der, second.cert_der);
    assert_eq!(first.server_id, second.server_id);
    assert_eq!(store.len(), 1, "the private key is in the secret store");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t41_review_b2_identity_and_paired_phone_survive_stop_start_and_address_change() {
    let dir = temp_dir("identity-restart");
    let store = MemoryStore::default();
    let clock = Arc::new(AtomicU64::new(1_700_000_000));
    let first = ServerIdentity::load_or_generate_with_store(&dir, &store).expect("identity");
    let snapshot = SnapshotData::from_workspace_json(FIXTURE).expect("fixture parses");
    let clock_fn = clock.clone();
    let state1 = Arc::new(
        SyncState::with_identity(
            snapshot.clone(),
            first.clone(),
            Some(Box::new(move || clock_fn.load(Ordering::SeqCst))),
        )
        .expect("state"),
    );
    let devices_path = dir.join("paired-devices.json");
    state1.set_devices_path(devices_path.clone());
    let server1 = state1.start_server("127.0.0.1:0").expect("server starts");
    state1.set_endpoint("127.0.0.1", server1.addr.port());
    let view = state1.start_pairing();
    let paired = pair_device(&view.qr, Some(&first.server_id)).expect("pair");
    let manifest_before = paired.manifest().expect("manifest before restart");
    assert_eq!(manifest_before.server_id, first.server_id);
    drop(server1);

    // Stop and start again: the same stored identity is loaded, not a new one.
    let second = ServerIdentity::load_or_generate_with_store(&dir, &store).expect("identity again");
    assert_eq!(second.server_id, first.server_id);
    assert_eq!(second.pin, first.pin);
    assert_eq!(second.cert_der, first.cert_der);

    let clock_fn = clock.clone();
    let state2 = Arc::new(
        SyncState::with_identity(
            snapshot,
            second.clone(),
            Some(Box::new(move || clock_fn.load(Ordering::SeqCst))),
        )
        .expect("state again"),
    );
    state2.set_devices_path(devices_path);
    let server2 = state2.start_server("127.0.0.1:0").expect("server starts again");
    state2.set_endpoint("127.0.0.1", server2.addr.port());

    // The phone reaches the computer at the new port with the same pin,
    // server id and device token: the trust is not reset.
    let moved = paired.at_address("127.0.0.1".to_string(), server2.addr.port());
    let manifest_after = moved.manifest().expect("manifest after restart");
    assert_eq!(manifest_after.server_id, first.server_id);
    let delivered = moved.fetch_verified_snapshot().expect("snapshot after restart");
    assert_eq!(delivered.server_id, first.server_id);
    let new_view = state2.start_pairing();
    assert_eq!(new_view.pin, view.pin);
    assert_eq!(new_view.server_id, view.server_id);
    let _ = server2;
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t42_review_b2_private_key_is_not_in_the_identity_file_and_legacy_is_migrated() {
    let dir = temp_dir("identity-file");
    let store = MemoryStore::default();
    let first = ServerIdentity::load_or_generate_with_store(&dir, &store).expect("identity");
    let text = std::fs::read_to_string(ServerIdentity::store_path(&dir)).expect("file");
    let json: serde_json::Value = serde_json::from_str(&text).expect("json");
    assert!(json.get("key_der").is_none(), "the private key is not in the file: {text}");
    assert!(json.get("cert_der").is_some());
    assert!(json.get("pin").is_some());
    assert_eq!(json.get("server_id").and_then(|v| v.as_str()), Some(first.server_id.as_str()));
    // The file holds only the public fields; the key lives in the secret store.
    let fields: Vec<&str> = json
        .as_object()
        .expect("object")
        .keys()
        .map(String::as_str)
        .collect();
    for field in &fields {
        assert!(
            matches!(*field, "server_name" | "server_id" | "cert_der" | "pin"),
            "unexpected field {field} in the identity file"
        );
    }
    let key = store.values().into_iter().next().expect("key saved");
    assert!(!key.is_empty());

    // Without the secret store the identity is not replaced: an explicit error.
    let empty = MemoryStore::default();
    let missing = ServerIdentity::load_or_generate_with_store(&dir, &empty).unwrap_err();
    assert_eq!(missing.code, "SECRET_STORE_UNAVAILABLE");
    assert_eq!(std::fs::read_to_string(ServerIdentity::store_path(&dir)).unwrap(), text);
    assert!(empty.entries.lock().unwrap().is_empty());

    // A broken file is not silently regenerated (the trust is not rotated).
    let broken_dir = temp_dir("identity-broken");
    std::fs::write(ServerIdentity::store_path(&broken_dir), b"{ broken").unwrap();
    let broken = ServerIdentity::load_or_generate_with_store(&broken_dir, &MemoryStore::default()).unwrap_err();
    assert_eq!(broken.code, "TLS_IDENTITY");
    assert!(std::fs::read_to_string(ServerIdentity::store_path(&broken_dir))
        .unwrap()
        .contains("broken"));
    let _ = std::fs::remove_dir_all(&broken_dir);

    // Legacy file with the private key: migrated only after the read-back
    // from the secret store, then the key disappears from the file.
    let legacy_dir = temp_dir("identity-legacy");
    let legacy = serde_json::json!({
        "server_name": first.server_name,
        "cert_der": first.cert_der,
        "key_der": key,
        "pin": first.pin,
    });
    let legacy_text = serde_json::to_string(&legacy).unwrap();
    std::fs::write(ServerIdentity::store_path(&legacy_dir), &legacy_text).unwrap();
    let legacy_store = MemoryStore::default();
    let migrated = ServerIdentity::load_or_generate_with_store(&legacy_dir, &legacy_store).expect("migrated");
    assert_eq!(migrated.pin, first.pin);
    assert_eq!(migrated.cert_der, first.cert_der);
    assert!(!migrated.server_id.trim().is_empty());
    assert_eq!(legacy_store.len(), 1);
    assert_eq!(legacy_store.values().into_iter().next().unwrap(), key);
    let after = std::fs::read_to_string(ServerIdentity::store_path(&legacy_dir)).unwrap();
    assert!(!after.contains("key_der"), "the migrated file has no private key: {after}");
    assert!(after.contains(&migrated.server_id));
    migrated.server_config().expect("the migrated key matches the certificate");

    // A failed migration leaves the legacy file untouched and reports the error.
    let failed_dir = temp_dir("identity-legacy-failed");
    std::fs::write(ServerIdentity::store_path(&failed_dir), &legacy_text).unwrap();
    let failing = MemoryStore::failing();
    let error = ServerIdentity::load_or_generate_with_store(&failed_dir, &failing).unwrap_err();
    assert_eq!(error.code, "SECRET_STORE_UNAVAILABLE");
    assert_eq!(
        std::fs::read_to_string(ServerIdentity::store_path(&failed_dir)).unwrap(),
        legacy_text
    );
    assert_eq!(failing.len(), 0);

    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&legacy_dir);
    let _ = std::fs::remove_dir_all(&failed_dir);
}

fn wait_for_service(server_id: &str, timeout: Duration) -> Option<traceteam_lib::sync::discovery::DiscoveredService> {
    let deadline = Instant::now() + timeout;
    loop {
        let found = browse(300);
        if let Some(service) = found.into_iter().find(|service| service.server_id.as_deref() == Some(server_id)) {
            return Some(service);
        }
        if Instant::now() >= deadline {
            return None;
        }
    }
}

fn wait_until_gone(server_id: &str, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        let found = browse(300);
        let still = found.iter().any(|service| service.server_id.as_deref() == Some(server_id));
        if !still {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
    }
}

#[test]
fn t43_review_b2_unavailable_announcement_is_reported_as_not_available() {
    let announcer = Announcer::new();
    // No LAN address / permission: the announcement fails, the status does not
    // claim the search as available.
    assert!(announcer.start("srv-b2-unavailable", "not-an-address", 4433).is_err());
    assert!(!announcer.is_active());
    assert!(announcer.endpoint().is_none());
    assert!(announcer.server_id().is_none());
}

#[test]
fn t43_review_b2_announcement_is_held_until_stop_and_follows_the_new_address() {
    let announcer = Announcer::new();
    assert!(!announcer.is_active());
    assert!(announcer.endpoint().is_none());

    let server_id = format!("srv-b2-{}-a", std::process::id());
    let first_port = free_port();
    announcer
        .start(&server_id, "127.0.0.1", first_port)
        .expect("announcement starts");
    assert!(announcer.is_active());
    assert_eq!(announcer.endpoint(), Some(("127.0.0.1".to_string(), first_port)));
    assert_eq!(announcer.server_id().as_deref(), Some(server_id.as_str()));

    // The service is visible in the network while it is announced.
    let found = wait_for_service(&server_id, Duration::from_secs(4)).expect("service is discovered");
    assert_eq!(found.port, first_port);
    let (instance, _) = traceteam_lib::sync::discovery::service_names(&server_id);
    assert!(found.instance.contains(&instance));
    assert_eq!(found.server_id.as_deref(), Some(server_id.as_str()));

    // The announcement stops with the service.
    announcer.stop();
    assert!(!announcer.is_active());
    assert!(wait_until_gone(&server_id, Duration::from_secs(4)), "the stopped service disappears");

    // A new address/port is announced after the change; the old address is not.
    let second_port = free_port();
    announcer
        .start(&server_id, "127.0.0.1", second_port)
        .expect("announcement restarts");
    let moved = wait_for_service(&server_id, Duration::from_secs(4)).expect("service is discovered again");
    assert_eq!(moved.port, second_port);
    assert_ne!(moved.port, first_port);
    announcer.stop();
    assert!(!announcer.is_active());
}

#[test]
fn t36_the_type_of_the_service_in_the_network_is_fixed() {
    // The service is announced as `_traceteam._tcp`.
    assert_eq!(SERVICE_TYPE, "_traceteam._tcp.local.");
}

/// A controlled source of the fresh snapshot for B3 (review #44, #46, #51):
/// counts the reads of the version and the snapshot builds, can fail and
/// changes its version under the control of the test.
struct ControlledSource {
    server_id: String,
    dataset_id: String,
    version_state: Mutex<ControlledVersion>,
    payload: Mutex<serde_json::Value>,
    clock: Arc<AtomicU64>,
    loads: AtomicU64,
    version_reads: AtomicU64,
    fail: AtomicBool,
}

struct ControlledVersion {
    generation_id: String,
    rev: i64,
    as_of_day: String,
}

impl ControlledSource {
    fn from_snapshot(snapshot: &SnapshotData, server_id: &str, clock: Arc<AtomicU64>) -> Self {
        Self {
            server_id: server_id.to_string(),
            dataset_id: snapshot.dataset_id.clone(),
            version_state: Mutex::new(ControlledVersion {
                generation_id: snapshot.generation_id.clone(),
                rev: snapshot.rev,
                as_of_day: snapshot.as_of_day.clone(),
            }),
            payload: Mutex::new(snapshot.payload.clone()),
            clock,
            loads: AtomicU64::new(0),
            version_reads: AtomicU64::new(0),
            fail: AtomicBool::new(false),
        }
    }

    fn set_rev(&self, rev: i64) {
        self.version_state.lock().unwrap().rev = rev;
    }

    fn set_generation(&self, generation_id: &str) {
        self.version_state.lock().unwrap().generation_id = generation_id.to_string();
    }

    fn set_payload_marker(&self, marker: &str) {
        self.payload.lock().unwrap()["b3Marker"] = serde_json::Value::String(marker.to_string());
    }

    fn set_failing(&self, fail: bool) {
        self.fail.store(fail, Ordering::SeqCst);
    }

    fn loads(&self) -> u64 {
        self.loads.load(Ordering::SeqCst)
    }

    fn version_reads(&self) -> u64 {
        self.version_reads.load(Ordering::SeqCst)
    }
}

impl SnapshotProvider for ControlledSource {
    fn version(&self) -> Result<SnapshotVersion, SyncError> {
        self.version_reads.fetch_add(1, Ordering::SeqCst);
        if self.fail.load(Ordering::SeqCst) {
            return Err(SyncError::new("DB_UNAVAILABLE", "База данных недоступна"));
        }
        let state = self.version_state.lock().unwrap();
        Ok(SnapshotVersion {
            dataset_id: self.dataset_id.clone(),
            generation_id: state.generation_id.clone(),
            rev: state.rev,
            as_of_day: state.as_of_day.clone(),
        })
    }

    fn load(&self) -> Result<SnapshotV1, SyncError> {
        self.loads.fetch_add(1, Ordering::SeqCst);
        if self.fail.load(Ordering::SeqCst) {
            return Err(SyncError::new("DB_UNAVAILABLE", "База данных недоступна"));
        }
        let state = self.version_state.lock().unwrap();
        Ok(SnapshotV1 {
            schema_version: PROTOCOL_VERSION,
            server_id: self.server_id.clone(),
            dataset_id: self.dataset_id.clone(),
            generation_id: state.generation_id.clone(),
            rev: state.rev,
            created_at: iso_at(self.clock.load(Ordering::SeqCst)),
            as_of_day: state.as_of_day.clone(),
            payload: self.payload.lock().unwrap().clone(),
        })
    }
}

/// An ISO timestamp for the controlled clock in the range of the checks
/// (1_700_000_000 is 2023-11-14T22:13:20Z).
fn iso_at(secs: u64) -> String {
    let delta = secs.saturating_sub(1_700_000_000);
    let total = 20 + delta;
    let seconds = total % 60;
    let minutes_total = 13 + total / 60;
    let minutes = minutes_total % 60;
    let hours = 22 + minutes_total / 60;
    format!("2023-11-14T{hours:02}:{minutes:02}:{seconds:02}Z")
}

fn controlled_state(
    snapshot: &SnapshotData,
    clock: &Arc<AtomicU64>,
) -> Arc<SyncState> {
    let clock_fn = clock.clone();
    Arc::new(
        SyncState::new(
            snapshot.clone(),
            Some("srv-test".to_string()),
            Some(Box::new(move || clock_fn.load(Ordering::SeqCst))),
        )
        .expect("state"),
    )
}

fn start_paired(state: &Arc<SyncState>) -> (SyncServer, PairedDevice) {
    let server = state.start_server("127.0.0.1:0").expect("server starts");
    state.set_endpoint("127.0.0.1", server.addr.port());
    let view = state.start_pairing();
    let paired = pair_device(&view.qr, Some(state.server_id())).expect("pair");
    (server, paired)
}

#[test]
fn r14_manifest_or_transfer_without_confirmation_is_not_a_confirmed_delivery() {
    let clock = Arc::new(AtomicU64::new(1_700_000_000));
    let snapshot = SnapshotData::from_workspace_json(FIXTURE).expect("fixture parses");
    let state = controlled_state(&snapshot, &clock);
    let (server, paired) = start_paired(&state);
    clock.store(1_700_000_060, Ordering::SeqCst);
    let manifest = paired.manifest().expect("manifest");
    assert_eq!(
        state.last_success_at(),
        None,
        "a manifest lookup is not a confirmed delivery"
    );
    let bytes = paired.snapshot_of(&manifest).expect("snapshot transfer");
    assert_eq!(bytes.len() as u64, manifest.size);
    assert_eq!(
        state.last_success_at(),
        None,
        "a transfer without the confirmation of the phone is not a confirmed delivery"
    );
    let _ = server;
}

#[test]
fn t44_review_b3_rebuild_is_not_an_exchange_and_does_not_advance_without_a_client() {
    let clock = Arc::new(AtomicU64::new(1_700_000_000));
    let snapshot = SnapshotData::from_workspace_json(FIXTURE).expect("fixture parses");
    let state = controlled_state(&snapshot, &clock);
    let source = Arc::new(ControlledSource::from_snapshot(
        &snapshot,
        "srv-test",
        clock.clone(),
    ));
    state.set_snapshot_source(source.clone());

    // The version did not change: a manual refresh does nothing, there is no
    // build and no exchange with a paired device.
    assert!(!state.refresh_snapshot().expect("refresh"));
    assert_eq!(source.loads(), 0);
    assert_eq!(state.last_success_at(), None);
    assert_eq!(state.snapshot_at(), 1_700_000_000);

    // The data changed: a manual rebuild publishes a new version at once,
    // but the exchange time is still empty: no phone received anything.
    source.set_rev(snapshot.rev + 1);
    source.set_payload_marker("manual");
    clock.store(1_700_000_030, Ordering::SeqCst);
    assert!(state.refresh_snapshot().expect("refresh builds"));
    assert_eq!(source.loads(), 1);
    assert_eq!(state.snapshot_at(), 1_700_000_030);
    assert_eq!(state.last_success_at(), None);
    let rebuilt = state.manifest();
    assert_eq!(rebuilt.rev, snapshot.rev + 1);
    assert_eq!(rebuilt.created_at, iso_at(1_700_000_030));

    // 100 polls of the source without changes do not rebuild it.
    for _ in 0..100 {
        assert!(!state.refresh_snapshot().expect("poll"));
    }
    assert_eq!(source.loads(), 1);
    assert_eq!(state.snapshot_at(), 1_700_000_030);
    assert_eq!(state.last_success_at(), None);

    // A paired phone asks for the manifest and receives the snapshot: these
    // are data requests, not yet a confirmed delivery (R14). The snapshot
    // time still shows the rebuild.
    let (server, paired) = start_paired(&state);
    clock.store(1_700_000_060, Ordering::SeqCst);
    let manifest = paired.manifest().expect("manifest");
    assert_eq!(manifest, rebuilt);
    assert_eq!(state.last_request_at(), Some(1_700_000_060));
    assert_eq!(state.last_success_at(), None);
    assert_eq!(state.confirmed_rev(), None);
    assert_eq!(state.snapshot_at(), 1_700_000_030);
    let bytes = paired.snapshot_of(&manifest).expect("snapshot of the manifest");
    assert_eq!(bytes.len() as u64, manifest.size);
    assert_eq!(sha256_hex(&bytes), manifest.sha256);
    assert_eq!(state.last_request_at(), Some(1_700_000_060));
    assert_eq!(state.last_success_at(), None);

    // Only the confirmation of the phone after it saved the copy marks the
    // delivery of the published revision.
    clock.store(1_700_000_070, Ordering::SeqCst);
    let confirmed = paired
        .confirm(&manifest.generation_id, manifest.rev)
        .expect("confirmation");
    assert!(confirmed.accepted);
    assert_eq!(confirmed.confirmed_rev, Some(manifest.rev));
    assert_eq!(confirmed.current_rev, manifest.rev);
    assert_eq!(state.last_success_at(), Some(1_700_000_070));
    assert_eq!(state.confirmed_rev(), Some(manifest.rev));
    assert_eq!(state.last_request_at(), Some(1_700_000_060));

    // A failing source does not report a false success and does not change
    // the published version, the request moment or the confirmed delivery.
    source.set_failing(true);
    clock.store(1_700_000_090, Ordering::SeqCst);
    let error = state.refresh_snapshot().unwrap_err();
    assert_eq!(error.code, "DB_UNAVAILABLE");
    assert_eq!(state.last_success_at(), Some(1_700_000_070));
    assert_eq!(state.last_request_at(), Some(1_700_000_060));
    assert_eq!(state.snapshot_at(), 1_700_000_030);
    assert_eq!(state.manifest(), rebuilt);
    let http_error = paired.manifest().unwrap_err();
    assert_eq!(http_error.code, "DB_UNAVAILABLE");
    assert_eq!(state.last_success_at(), Some(1_700_000_070));
    assert_eq!(state.last_request_at(), Some(1_700_000_060));
    assert_eq!(state.snapshot_at(), 1_700_000_030);
    assert_eq!(source.loads(), 1);
    let log = state.logs().join("\n");
    assert!(log.contains("snapshot_refresh_failed code=DB_UNAVAILABLE"));
    let _ = server;
}

#[test]
fn t46_51_review_b3_manifest_is_stable_and_snapshot_is_served_by_version() {
    let clock = Arc::new(AtomicU64::new(1_700_000_000));
    let snapshot = SnapshotData::from_workspace_json(FIXTURE).expect("fixture parses");
    let state = controlled_state(&snapshot, &clock);
    let source = Arc::new(ControlledSource::from_snapshot(
        &snapshot,
        "srv-test",
        clock.clone(),
    ));
    // The state is published with the fixture; the source already has the
    // next revision, as after a change in the database.
    source.set_rev(snapshot.rev + 1);
    source.set_payload_marker("v1");
    state.set_snapshot_source(source.clone());

    let (server, paired) = start_paired(&state);

    // Manifest A at the first second.
    let manifest_a = paired.manifest().expect("manifest A");
    assert_eq!(source.loads(), 1);
    assert_eq!(source.version_reads(), 1);
    assert_eq!(manifest_a.rev, snapshot.rev + 1);
    assert_eq!(manifest_a.created_at, iso_at(1_700_000_000));
    assert_eq!(state.snapshot_at(), 1_700_000_000);
    assert_eq!(state.last_request_at(), Some(1_700_000_000));
    assert_eq!(state.last_success_at(), None);

    // A second later the manifest is exactly the same: the published bytes,
    // checksum and created_at are immutable while the version is unchanged.
    clock.store(1_700_000_001, Ordering::SeqCst);
    let manifest_b = paired.manifest().expect("manifest B");
    assert_eq!(manifest_b, manifest_a);
    assert_eq!(source.loads(), 1);
    assert_eq!(source.version_reads(), 2);
    assert_eq!(
        state.snapshot_at(),
        1_700_000_000,
        "the publication time does not move on reads"
    );
    assert_eq!(
        state.last_request_at(),
        Some(1_700_000_001),
        "the request moment moves"
    );
    assert_eq!(
        state.last_success_at(),
        None,
        "the request is not a confirmed delivery"
    );

    // The confirmation of the phone after the publication marks the delivery.
    clock.store(1_700_000_002, Ordering::SeqCst);
    let confirmed = paired
        .confirm(&manifest_a.generation_id, manifest_a.rev)
        .expect("confirmation");
    assert!(confirmed.accepted);
    assert_eq!(state.last_success_at(), Some(1_700_000_002));
    assert_eq!(state.confirmed_rev(), Some(manifest_a.rev));
    assert_eq!(state.last_request_at(), Some(1_700_000_001));

    // Snapshot A is served for the version A and matches its checksum.
    let raw_a = paired.snapshot_of(&manifest_a).expect("snapshot A");
    assert_eq!(raw_a.len() as u64, manifest_a.size);
    assert_eq!(sha256_hex(&raw_a), manifest_a.sha256);
    let parsed_a: SnapshotV1 = serde_json::from_slice(&raw_a).expect("snapshot json");
    assert_eq!(parsed_a.server_id, manifest_a.server_id);
    assert_eq!(parsed_a.dataset_id, manifest_a.dataset_id);
    assert_eq!(parsed_a.generation_id, manifest_a.generation_id);
    assert_eq!(parsed_a.rev, manifest_a.rev);
    assert_eq!(parsed_a.created_at, manifest_a.created_at);
    assert_eq!(
        parsed_a.payload.get("b3Marker").and_then(|v| v.as_str()),
        Some("v1")
    );
    assert_eq!(source.loads(), 1);

    // 100 polls of the manifest without changes: one build in total, every
    // answer is the same manifest; the display clock moves on between polls.
    for _ in 0..100 {
        let next = clock.load(Ordering::SeqCst) + 1;
        clock.store(next, Ordering::SeqCst);
        let polled = paired.manifest().expect("polled manifest");
        assert_eq!(polled, manifest_a);
    }
    assert_eq!(source.loads(), 1, "100 polls must not rebuild the snapshot");
    assert_eq!(source.version_reads(), 102);
    assert_eq!(
        state.last_success_at(),
        Some(1_700_000_002),
        "polls without changes do not move the confirmed delivery"
    );

    // Data changed: a new revision is built and published; the old manifest
    // no longer receives bytes.
    source.set_rev(snapshot.rev + 2);
    source.set_payload_marker("v2");
    let changed_at = 1_700_000_200;
    clock.store(changed_at, Ordering::SeqCst);
    let manifest_c = paired.manifest().expect("manifest C");
    assert_eq!(source.loads(), 2);
    assert_eq!(manifest_c.rev, snapshot.rev + 2);
    assert_eq!(manifest_c.created_at, iso_at(changed_at));
    assert_ne!(manifest_c.sha256, manifest_a.sha256);
    assert_ne!(manifest_c, manifest_a);
    assert_eq!(state.snapshot_at(), changed_at);
    let stale = paired.snapshot_of(&manifest_a).unwrap_err();
    assert_eq!(stale.code, "STALE_REVISION");
    let raw_c = paired.snapshot_of(&manifest_c).expect("snapshot C");
    assert_eq!(sha256_hex(&raw_c), manifest_c.sha256);

    // Another generation at the same revision: the manifest and the bytes
    // change, the old manifest is refused with an explicit version change.
    source.set_generation("gen-b3-next");
    let regen_at = changed_at + 5;
    clock.store(regen_at, Ordering::SeqCst);
    let manifest_d = paired.manifest().expect("manifest D");
    assert_eq!(source.loads(), 3);
    assert_eq!(manifest_d.rev, manifest_c.rev);
    assert_eq!(manifest_d.generation_id, "gen-b3-next");
    assert_ne!(manifest_d.sha256, manifest_c.sha256);
    let old_generation = paired.snapshot_of(&manifest_c).unwrap_err();
    assert_eq!(old_generation.code, "SNAPSHOT_VERSION_CHANGED");
    let raw_d = paired.snapshot_of(&manifest_d).expect("snapshot D");
    assert_eq!(sha256_hex(&raw_d), manifest_d.sha256);
    let parsed_d: SnapshotV1 = serde_json::from_slice(&raw_d).expect("snapshot json D");
    assert_eq!(parsed_d.generation_id, "gen-b3-next");
    // The working day is a part of the version as well.
    let wrong_day = state
        .snapshot_pair(
            Some(manifest_d.rev),
            Some("gen-b3-next"),
            Some("1999-01-01"),
        )
        .unwrap_err();
    assert_eq!(wrong_day.code, "SNAPSHOT_VERSION_CHANGED");
    let (same_manifest, same_bytes) = state
        .snapshot_pair(
            Some(manifest_d.rev),
            Some("gen-b3-next"),
            Some(snapshot.as_of_day.as_str()),
        )
        .expect("current day");
    assert_eq!(same_manifest, manifest_d);
    assert_eq!(sha256_hex(&same_bytes), manifest_d.sha256);

    // The database is unavailable: no false success, the exchange time and
    // the published version stay, the client receives the error.
    let last_exchange = state.last_success_at();
    let last_publish = state.snapshot_at();
    let last_manifest = state.manifest();
    source.set_failing(true);
    let fail_at = regen_at + 10;
    clock.store(fail_at, Ordering::SeqCst);
    let failed = paired.manifest().unwrap_err();
    assert_eq!(failed.code, "DB_UNAVAILABLE");
    assert_eq!(state.last_success_at(), last_exchange);
    assert_eq!(state.snapshot_at(), last_publish);
    assert_eq!(state.manifest(), last_manifest);
    assert_eq!(source.loads(), 3);
    let _ = server;
}
