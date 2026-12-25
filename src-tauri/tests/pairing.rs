//! T06 — protected local delivery: pinned TLS, one-time pairing and snapshot checks.
use std::io::{Read, Write};
use std::net::TcpStream;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use traceteam_lib::sync::identity::{SecretStore, ServerIdentity};
use traceteam_lib::sync::pairing::{
    fetch_manifest, pair_device, PairingPayload, SnapshotData, SyncState,
};
use traceteam_lib::sync::SyncError;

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

#[test]
fn t06_pairing_refuses_invalid_used_expired_and_unpaired_clients() {
    let clock = Arc::new(AtomicU64::new(1_000_000));
    let state = state_with_clock(clock.clone());
    let server = state.start_server("127.0.0.1:0").expect("server starts");
    state.set_endpoint("127.0.0.1", server.addr.port());

    let view = state.start_pairing();
    assert_eq!(view.version, 1);
    assert_eq!(view.ttl_seconds, 120);
    assert_eq!(view.expires_at, 1_000_120);
    assert_eq!(view.server_id, "srv-test");
    let payload = PairingPayload::parse_qr(&view.qr).expect("qr parses");
    assert_eq!(payload.port, server.addr.port());
    assert_eq!(payload.pin, view.pin);

    // Plain HTTP on the TLS port is rejected and never returns data
    {
        let mut tcp = TcpStream::connect(server.addr).expect("tcp connect");
        let _ = tcp.set_read_timeout(Some(Duration::from_millis(500)));
        let _ = tcp.write_all(b"GET /v1/manifest HTTP/1.1\r\nHost: traceteam.local\r\n\r\n");
        let mut raw = Vec::new();
        let _ = tcp.read_to_end(&mut raw);
        let text = String::from_utf8_lossy(&raw);
        assert!(!text.contains("200 OK"), "plain HTTP must not succeed: {text}");
        assert!(!text.contains("TT-127"), "plain HTTP must not expose snapshot");
    }

    // 1. Invalid TLS pin (wrong binding) is refused before sending the secret
    let other_identity = traceteam_lib::sync::identity::ServerIdentity::generate().unwrap();
    let wrong_pin_qr = PairingPayload {
        pin: other_identity.pin.clone(),
        ..payload.clone()
    }
    .to_qr()
    .unwrap();
    let err = pair_device(&wrong_pin_qr, None).unwrap_err();
    assert_eq!(err.code, "TLS_FAILED");

    // 2. Wrong pairing secret over valid TLS is refused
    let wrong_secret_qr = PairingPayload {
        secret: "wrong-secret-0123456789abcdef".to_string(),
        ..payload.clone()
    }
    .to_qr()
    .unwrap();
    let err = pair_device(&wrong_secret_qr, None).unwrap_err();
    assert_eq!(err.code, "PAIR_INVALID");

    // 3. Pairing with wrong expected server identity is refused locally
    let err = pair_device(&view.qr, Some("srv-other")).unwrap_err();
    assert_eq!(err.code, "SERVER_MISMATCH");

    // 4. Successful one-time pairing; reuse of the same code is refused
    let paired = pair_device(&view.qr, Some("srv-test")).expect("pair succeeds");
    assert_eq!(paired.summary.server_id, "srv-test");
    assert!(!paired.summary.device_id.is_empty());
    let err = pair_device(&view.qr, None).unwrap_err();
    assert_eq!(err.code, "PAIR_USED");

    // 5. Unpaired client: no token and forged token are refused
    let err = fetch_manifest(&payload, None).unwrap_err();
    assert_eq!(err.code, "UNAUTHENTICATED");
    let err = fetch_manifest(&payload, Some("forged-token")).unwrap_err();
    assert_eq!(err.code, "UNAUTHENTICATED");

    // 6. Revoked device loses access immediately
    assert!(state.revoke_device(&paired.summary.device_id));
    let err = paired.manifest().unwrap_err();
    assert_eq!(err.code, "DEVICE_REVOKED");

    // 7. Starting a new code invalidates the previous unused code
    let view2 = state.start_pairing();
    let view3 = state.start_pairing();
    assert_ne!(view2.qr, view3.qr);
    let err = pair_device(&view2.qr, None).unwrap_err();
    assert_eq!(err.code, "PAIR_INVALID");

    // 8. Expired secret is refused (TTL 120 seconds)
    clock.store(1_000_000 + 121, Ordering::SeqCst);
    let err = pair_device(&view3.qr, None).unwrap_err();
    assert_eq!(err.code, "PAIR_EXPIRED");

    // 9. Diagnostic log never contains the QR content or the secret
    let logs = state.logs();
    assert!(logs.iter().any(|l| l.contains("pairing_started")));
    assert!(logs.iter().any(|l| l.contains("device_paired")));
    assert!(logs.iter().all(|l| !l.contains(&view.qr) && !l.contains(&payload.secret)));
    assert!(logs.iter().all(|l| !l.contains("TT-127")));

    // 10. Malformed QR or non-LAN address is rejected
    assert_eq!(PairingPayload::parse_qr("http://example.org/pair").unwrap_err().code, "INVALID_QR");
    assert_eq!(PairingPayload::parse_qr("garbage").unwrap_err().code, "INVALID_QR");
    let public_qr = PairingPayload {
        host: "8.8.8.8".to_string(),
        ..payload.clone()
    }
    .to_qr()
    .unwrap();
    assert_eq!(pair_device(&public_qr, None).unwrap_err().code, "INVALID_QR");

    server.stop();
}

/// An isolated file store of the identity secret for the restart check.
struct FileStore(std::path::PathBuf);

impl SecretStore for FileStore {
    fn get(&self, _account: &str) -> Result<Option<Vec<u8>>, SyncError> {
        match std::fs::read(&self.0) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(SyncError::new("SECRET_STORE_UNAVAILABLE", e.to_string())),
        }
    }

    fn set(&self, _account: &str, value: &[u8]) -> Result<(), SyncError> {
        std::fs::write(&self.0, value)
            .map_err(|e| SyncError::new("SECRET_STORE_UNAVAILABLE", e.to_string()))
    }

    fn delete(&self, _account: &str) -> Result<(), SyncError> {
        let _ = std::fs::remove_file(&self.0);
        Ok(())
    }
}

#[test]
fn t45_review_b2_revocation_is_persisted_and_storage_failure_is_reported() {
    let dir = std::env::temp_dir().join(format!("traceteam-b2-revoke-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let good = dir.join("paired-devices.json");
    let store = FileStore(dir.join("secret.bin"));

    let clock = Arc::new(AtomicU64::new(1_000_000));
    let identity = ServerIdentity::load_or_generate_with_store(&dir, &store).expect("identity");
    let server_id = identity.server_id.clone();
    let snapshot = SnapshotData::from_workspace_json(FIXTURE).expect("fixture parses");
    let clock_fn = clock.clone();
    let state = Arc::new(
        SyncState::with_identity(
            snapshot.clone(),
            identity,
            Some(Box::new(move || clock_fn.load(Ordering::SeqCst))),
        )
        .expect("state"),
    );
    state.set_devices_path(good.clone());
    let server = state.start_server("127.0.0.1:0").expect("server starts");
    state.set_endpoint("127.0.0.1", server.addr.port());
    let view = state.start_pairing();
    let payload = PairingPayload::parse_qr(&view.qr).unwrap();
    let paired = pair_device(&view.qr, Some(&server_id)).expect("pair");
    assert!(paired.manifest().is_ok(), "the paired phone reads the manifest");

    // The storage of the device list fails: the revocation is not confirmed,
    // but the device is refused right away.
    let blocker = dir.join("blocked");
    std::fs::write(&blocker, b"not a directory").unwrap();
    state.set_devices_path(blocker.join("paired-devices.json"));
    let error = state
        .revoke_device_checked(&paired.summary.device_id)
        .unwrap_err();
    assert_eq!(error.code, "DEVICE_STORE_FAILED");
    assert_eq!(paired.manifest().unwrap_err().code, "DEVICE_REVOKED");

    // After the storage returns the revoked state is written; a restart loads it.
    state.set_devices_path(good.clone());
    assert!(state
        .revoke_device_checked(&paired.summary.device_id)
        .expect("the revocation is persisted"));
    drop(server);

    let identity2 = ServerIdentity::load_or_generate_with_store(&dir, &store).expect("identity again");
    let clock_fn = clock.clone();
    let state2 = Arc::new(
        SyncState::with_identity(
            snapshot,
            identity2,
            Some(Box::new(move || clock_fn.load(Ordering::SeqCst))),
        )
        .expect("state again"),
    );
    state2.set_devices_path(good);
    let server2 = state2.start_server("127.0.0.1:0").expect("server starts");
    state2.set_endpoint("127.0.0.1", server2.addr.port());
    let moved = paired.at_address("127.0.0.1".to_string(), server2.addr.port());
    assert_eq!(moved.manifest().unwrap_err().code, "DEVICE_REVOKED");

    // Diagnostics contain no secret and no key material.
    let log = state.logs().join("\n");
    assert!(!log.contains(&payload.secret));
    assert!(!log.contains(&view.qr));
    assert!(!log.contains(&paired.payload.secret));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t45_review_b2_pairing_is_not_confirmed_when_devices_cannot_be_saved() {
    let dir = std::env::temp_dir().join(format!("traceteam-b2-pair-store-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let good = dir.join("paired-devices.json");
    let blocker = dir.join("blocked");
    std::fs::write(&blocker, b"not a directory").unwrap();

    let clock = Arc::new(AtomicU64::new(1_000_000));
    let state = state_with_clock(clock);
    state.set_devices_path(blocker.join("paired-devices.json"));
    let view = state.start_pairing();
    let payload = PairingPayload::parse_qr(&view.qr).unwrap();
    let error = state.pair_request(&payload.secret, Some("iPhone")).unwrap_err();
    assert_eq!(error.code, "DEVICE_STORE_FAILED");
    assert_eq!(state.devices().len(), 0, "the failed pairing is not kept in memory");

    // The one-time code is released after the failed write and works once
    // the storage is available again.
    state.set_devices_path(good);
    let response = state
        .pair_request(&payload.secret, Some("iPhone"))
        .expect("pairing succeeds after the storage is back");
    assert!(!response.device_id.is_empty());
    assert_eq!(state.pair_request(&payload.secret, Some("iPhone")).unwrap_err().code, "PAIR_USED");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t06_fixed_t02_snapshot_delivered_over_tls_without_trash() {
    let clock = Arc::new(AtomicU64::new(1_700_000_000));
    // Add a trashed synthetic task to verify snapshot excludes trash data
    let mut value: serde_json::Value = serde_json::from_str(FIXTURE).unwrap();
    value["tasks"].as_array_mut().unwrap().push(serde_json::json!({
        "id": "trash-task-1",
        "kind": "atomic",
        "parentId": null,
        "title": "Удалённая задача",
        "description": "Скрыто",
        "jiraKey": "TT-999",
        "position": 999,
        "createdAt": "2026-12-09T10:00:00Z",
        "trashGroupId": "trash-group-1"
    }));
    value["trashGroups"] = serde_json::json!([{ "id": "trash-group-1", "removedAt": "2026-12-09T10:00:00Z", "rootId": "trash-task-1" }]);
    let snapshot = SnapshotData::from_workspace_value(&value).unwrap();
    let clock_fn = clock.clone();
    let state = Arc::new(
        SyncState::new(
            snapshot,
            Some("srv-t02".to_string()),
            Some(Box::new(move || clock_fn.load(Ordering::SeqCst))),
        )
        .unwrap(),
    );
    let server = state.start_server("127.0.0.1:0").unwrap();
    state.set_endpoint("127.0.0.1", server.addr.port());

    let view = state.start_pairing();
    let paired = pair_device(&view.qr, Some("srv-t02")).expect("pair");
    let manifest = paired.manifest().expect("manifest over TLS");
    assert_eq!(manifest.schema_version, 1);
    assert_eq!(manifest.server_id, "srv-t02");
    assert_eq!(manifest.rev, 1);
    assert_eq!(manifest.size as usize, state.snapshot_bytes().len());

    let snapshot = paired.fetch_verified_snapshot().expect("verified snapshot");
    assert_eq!(snapshot.schema_version, 1);
    assert_eq!(snapshot.server_id, "srv-t02");
    assert_eq!(snapshot.rev, manifest.rev);
    assert_eq!(snapshot.as_of_day, "2026-12-09");
    let tasks = snapshot.payload["tasks"].as_array().unwrap();
    assert!(tasks.iter().any(|t| t["jiraKey"] == "TT-127"), "TT-127 is delivered");
    assert!(tasks.iter().all(|t| t["jiraKey"] != "TT-999"), "trash task excluded");
    assert_eq!(snapshot.payload["trashGroups"].as_array().unwrap().len(), 0);
    assert!(snapshot.payload["cycles"].as_array().unwrap().iter().all(|c| c["taskId"] != "trash-task-1"));

    // Snapshot request for another revision is refused
    let err = paired.snapshot(manifest.rev + 1).unwrap_err();
    assert_eq!(err.code, "STALE_REVISION");

    server.stop();
}
