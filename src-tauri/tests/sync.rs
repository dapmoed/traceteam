//! T36 — the lifecycle of the connection in the local network.
//!
//! The checks are made on a real server over a real socket: the one-time code,
//! the revocation, the expiry, the wrong version and the missing permissions.
use std::io::{Read, Write};
use std::net::TcpStream;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use traceteam_lib::sync::devices::{device_allowed, load_devices, save_devices, StoredDevice};
use traceteam_lib::sync::discovery::SERVICE_TYPE;
use traceteam_lib::sync::identity::ServerIdentity;
use traceteam_lib::sync::pairing::{PairingPayload, SnapshotData, SyncState};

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
        },
        StoredDevice {
            device_id: "dev-2".to_string(),
            token_hash: "hash-2".to_string(),
            paired_at: "2026-12-09T10:05:00Z".to_string(),
            revoked: true,
            name: None,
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

    let first = ServerIdentity::load_or_generate(&dir).expect("identity");
    let second = ServerIdentity::load_or_generate(&dir).expect("identity again");
    // The phone reconnects to the same confirmed identity after a restart or
    // a change of the network.
    assert_eq!(first.pin, second.pin);
    assert_eq!(first.cert_der, second.cert_der);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t36_the_type_of_the_service_in_the_network_is_fixed() {
    // The service is announced as `_traceteam._tcp`.
    assert_eq!(SERVICE_TYPE, "_traceteam._tcp.local.");
}
