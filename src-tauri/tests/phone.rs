//! T37 — the phone: the local copy and the commands that are allowed.
//!
//! The copy is replaced as a whole and only after the check: the previous
//! copy survives a failed transfer.
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use traceteam_lib::commands::phone::{
    handler_command_names, is_allowed, load_config, write_atomic, PhoneConfig, PhoneState,
    ALLOWED_PHONE_COMMANDS, PHONE_HANDLER_PATHS,
};
use traceteam_lib::sync::identity::SecretStore;
use traceteam_lib::sync::manifest::{sha256_hex, ManifestV1};
use traceteam_lib::sync::phone_client::{
    clear_session, load_session, pair_and_save, read_copy_file, read_sync_meta, refresh_copy,
    save_session, session_account, PhoneSession, PHONE_META_FILE,
};
use traceteam_lib::sync::pairing::{SnapshotData, SyncServer, SyncState};
use traceteam_lib::sync::snapshot::{encode_snapshot, manifest_of, SnapshotV1};
use traceteam_lib::sync::SyncError;

fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("traceteam-phone-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn snapshot(rev: i64, generation: &str) -> SnapshotV1 {
    SnapshotV1 {
        schema_version: 1,
        server_id: "srv-1".to_string(),
        dataset_id: "dataset-1".to_string(),
        generation_id: generation.to_string(),
        rev,
        created_at: "2026-12-09T10:00:00Z".to_string(),
        as_of_day: "2026-12-09".to_string(),
        payload: serde_json::json!({
            "schemaVersion": 1,
            "asOfDay": "2026-12-09",
            "tasks": [{ "id": "t-1", "title": "Задача" }],
        }),
    }
}

#[test]
fn t37_the_phone_has_no_command_of_a_work_mutation() {
    for command in ALLOWED_PHONE_COMMANDS {
        assert!(is_allowed(command));
    }
    // Review #40: the real handler of the mobile build is generated from the
    // same list that is checked here, so this is the registered set, not a
    // separate constant.
    assert_eq!(handler_command_names(), ALLOWED_PHONE_COMMANDS.to_vec());
    assert!(PHONE_HANDLER_PATHS.iter().any(|path| path.ends_with("::phone_read_copy")));
    assert!(PHONE_HANDLER_PATHS.iter().all(|path| !path.contains("::workspace::")));
    // The commands that change the work data, export, restore or run the
    // LAN server stay on the computer.
    for forbidden in [
        "apply_changes",
        "read_workspace",
        "export_files",
        "run_backup",
        "restore_backup",
        "start_pairing",
        "sync_stop",
        "sync_refresh",
        "sync_discover",
        "open_jira_issue",
        "load_calendar_source",
        "backup_status",
        "verify_backup",
        "choose_backup_folder",
    ] {
        assert!(!is_allowed(forbidden), "{forbidden} must not be allowed on the phone");
    }
}

#[test]
fn t37_the_copy_of_the_phone_is_written_atomically() {
    let dir = temp_dir("atomic");
    let path = dir.join("phone-copy.json");
    write_atomic(&path, "{\"rev\":12}").expect("written");
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "{\"rev\":12}");
    // The temporary file does not stay next to the copy.
    assert!(!dir.join("phone-copy.tmp").exists());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t37_the_snapshot_of_the_phone_passes_the_manifest_check() {
    let snapshot = snapshot(12, "generation-1");
    let bytes = encode_snapshot(&snapshot).expect("encoded");
    let manifest: ManifestV1 = manifest_of(&snapshot, &bytes);
    assert_eq!(manifest.size, bytes.len() as u64);
    assert_eq!(manifest.sha256, sha256_hex(&bytes));
    assert_eq!(manifest.rev, 12);
}

#[test]
fn t37_the_configuration_of_the_phone_is_stored_on_the_device() {
    let dir = temp_dir("config");
    let path = dir.join("phone-config.json");
    let config = PhoneConfig {
        view: "week".to_string(),
        employee_id: Some("emp-1".to_string()),
        day: Some("2026-12-09".to_string()),
        theme: "dark".to_string(),
    };
    let text = serde_json::to_string(&config).unwrap();
    write_atomic(&path, &text).expect("written");
    let stored: PhoneConfig = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(stored, config);
    // The configuration survives the restart of the application; a missing
    // file gives the default values.
    assert_eq!(load_config(&path), config);
    assert_eq!(load_config(&dir.join("missing.json")), PhoneConfig::default());
    std::fs::write(&path, "{ broken").unwrap();
    assert_eq!(load_config(&path), PhoneConfig::default());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t37_the_state_of_the_phone_points_to_the_files_of_the_application() {
    let dir = temp_dir("state");
    let state = PhoneState {
        copy_path: dir.join("phone-copy.json"),
        config_path: dir.join("phone-config.json"),
        config: std::sync::Mutex::new(PhoneConfig::default()),
    };
    assert!(state.copy_path.starts_with(&dir));
    assert!(state.config_path.starts_with(&dir));
    // The copy of the work set is not a database: it is a file of the copy.
    assert_ne!(state.copy_path.extension().and_then(|e| e.to_str()), Some("db"));

    let _ = std::fs::remove_dir_all(&dir);
}

/// An isolated store of secrets for the checks of the phone: the real
/// keychain of the user is never touched.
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

fn server_with_snapshot(snapshot: SnapshotV1) -> (Arc<SyncState>, SyncServer) {
    let data = SnapshotData::from_snapshot(snapshot);
    let state = Arc::new(
        SyncState::new(
            data,
            Some("srv-1".to_string()),
            Some(Box::new(|| 1_700_000_000)),
        )
        .expect("state"),
    );
    let server = state.start_server("127.0.0.1:0").expect("server starts");
    state.set_endpoint("127.0.0.1", server.addr.port());
    (state, server)
}

fn paired_dir(tag: &str, state: &Arc<SyncState>, store: &MemoryStore) -> (PathBuf, PathBuf, PathBuf) {
    let dir = temp_dir(tag);
    let view = state.start_pairing();
    let summary = pair_and_save(store, &dir, &view.qr, Some("srv-1")).expect("paired");
    assert_eq!(summary.server_id, "srv-1");
    let copy_path = dir.join("phone-copy.json");
    let meta_path = dir.join(PHONE_META_FILE);
    (dir, copy_path, meta_path)
}

#[test]
fn t06_review_b4_phone_receives_first_and_next_revision_and_keeps_copy_offline() {
    let store = MemoryStore::default();
    let (state, server) = server_with_snapshot(snapshot(1, "generation-1"));
    let (dir, copy_path, meta_path) = paired_dir("b4-revisions", &state, &store);

    // The session is stored in the secret storage, not in a file next to the
    // copy, and the one-time secret of the QR is not kept.
    let session = load_session(&store, &dir).expect("session").expect("paired session");
    assert_eq!(session.server_id, "srv-1");
    assert!(!session.token.is_empty());
    assert!(session.pin.len() == 43);
    // The one-time secret of the QR code is not kept in the stored session:
    // only the token and the pinned identity are stored.
    for value in store.values() {
        let text = String::from_utf8_lossy(&value);
        assert!(!text.contains("\"secret\""), "the QR secret is not stored");
    }
    // The copy folder has no files with the token.
    for entry in std::fs::read_dir(&dir).unwrap() {
        let path = entry.unwrap().path();
        if let Ok(text) = std::fs::read_to_string(&path) {
            assert!(!text.contains(&session.token), "the token is not in the plain file {path:?}");
        }
    }
    assert_ne!(session_account(&dir), session_account(&temp_dir("b4-other-account")));

    // The first snapshot is received and stored atomically.
    let first = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_100)
        .expect("first copy");
    assert_eq!(first.rev, 1);
    assert_eq!(first.last_success_at, 1_700_000_100);
    let copy = read_copy_file(&copy_path).expect("stored copy");
    assert_eq!(copy.rev, 1);
    assert_eq!(copy.generation_id, "generation-1");
    assert_eq!(copy.as_of_day, "2026-12-09");
    let meta = read_sync_meta(&meta_path).expect("meta");
    assert_eq!(meta.last_success_at, 1_700_000_100);
    assert_eq!(meta.rev, 1);
    assert!(!std::fs::read_to_string(&copy_path).unwrap().contains(&session.token));
    assert!(!std::fs::read_to_string(&meta_path).unwrap().contains(&session.token));

    // The next revision replaces the copy and updates the receipt moment.
    state.update_snapshot(snapshot(2, "generation-1"));
    let second = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_200)
        .expect("second copy");
    assert_eq!(second.rev, 2);
    assert_eq!(read_copy_file(&copy_path).unwrap().rev, 2);
    assert_eq!(read_sync_meta(&meta_path).unwrap().last_success_at, 1_700_000_200);

    // Without the network the copy and the last success moment stay: the
    // reading works offline.
    drop(server);
    let failed = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_300)
        .unwrap_err();
    assert!(!failed.code.is_empty());
    assert_eq!(read_copy_file(&copy_path).unwrap().rev, 2);
    assert_eq!(read_sync_meta(&meta_path).unwrap().last_success_at, 1_700_000_200);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t06_review_b4_generation_change_needs_confirmation_and_old_copy_survives() {
    let store = MemoryStore::default();
    let (state, server) = server_with_snapshot(snapshot(5, "generation-1"));
    let (dir, copy_path, meta_path) = paired_dir("b4-generation", &state, &store);
    refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_100).expect("first copy");
    assert_eq!(read_copy_file(&copy_path).unwrap().generation_id, "generation-1");

    // The restored database has another generation (and its own revision
    // numbering): the old copy is not replaced without the confirmation.
    state.update_snapshot(snapshot(1, "generation-2"));
    let refused = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_200)
        .unwrap_err();
    assert_eq!(refused.code, "SNAPSHOT_GENERATION_CHANGED");
    let kept = read_copy_file(&copy_path).unwrap();
    assert_eq!(kept.generation_id, "generation-1");
    assert_eq!(kept.rev, 5);
    assert_eq!(read_sync_meta(&meta_path).unwrap().last_success_at, 1_700_000_100);

    // After the explicit confirmation the new generation is accepted.
    let accepted = refresh_copy(&store, &dir, &copy_path, &meta_path, true, 1_700_000_300)
        .expect("accepted generation");
    assert_eq!(accepted.generation_id, "generation-2");
    assert_eq!(accepted.rev, 1);
    let copy = read_copy_file(&copy_path).unwrap();
    assert_eq!(copy.generation_id, "generation-2");
    assert_eq!(copy.rev, 1);
    assert_eq!(read_sync_meta(&meta_path).unwrap().last_success_at, 1_700_000_300);

    // An older revision of the same generation is refused and the copy stays.
    state.update_snapshot(snapshot(0, "generation-2"));
    let stale = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_400)
        .unwrap_err();
    assert_eq!(stale.code, "SNAPSHOT_STALE_REVISION");
    assert_eq!(read_copy_file(&copy_path).unwrap().rev, 1);
    assert_eq!(read_sync_meta(&meta_path).unwrap().last_success_at, 1_700_000_300);

    let _ = server;
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t06_review_b4_unpaired_phone_reports_it_and_storage_failure_is_explicit() {
    let dir = temp_dir("b4-unpaired");
    let store = MemoryStore::default();
    let copy_path = dir.join("phone-copy.json");
    let meta_path = dir.join(PHONE_META_FILE);
    let error = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_100)
        .unwrap_err();
    assert_eq!(error.code, "NOT_PAIRED");
    assert!(!copy_path.exists());

    // The session cannot be saved into an unavailable secret storage: the
    // pairing is not reported as successful and no secret is written to a
    // plain file.
    let (state, server) = server_with_snapshot(snapshot(1, "generation-1"));
    let failing = MemoryStore::failing();
    let view = state.start_pairing();
    let error = pair_and_save(&failing, &dir, &view.qr, Some("srv-1")).unwrap_err();
    assert_eq!(error.code, "PAIRING_STORE_FAILED");
    assert!(!copy_path.exists());
    assert!(!dir.join("paired-session.json").exists());

    // The session can be cleared explicitly.
    let good = temp_dir("b4-clear");
    let view = state.start_pairing();
    let summary = pair_and_save(&store, &good, &view.qr, Some("srv-1")).expect("paired");
    assert!(!summary.device_id.is_empty());
    let session: PhoneSession = load_session(&store, &good).unwrap().unwrap();
    save_session(&store, &good, &session).expect("saved again");
    clear_session(&store, &good).expect("cleared");
    assert!(load_session(&store, &good).unwrap().is_none());

    let _ = server;
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&good);
}
