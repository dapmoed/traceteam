//! T37 — the phone: the local copy and the commands that are allowed.
//!
//! The copy is replaced as a whole and only after the check: the previous
//! copy survives a failed transfer.
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use traceteam_lib::commands::phone::{
    handler_command_names, is_allowed, load_config, open_jira_for_phone, write_atomic, PhoneConfig,
    PhoneState, ALLOWED_PHONE_COMMANDS, PHONE_HANDLER_PATHS,
};
use traceteam_lib::sync::discovery::Announcer;
use traceteam_lib::sync::identity::SecretStore;
use traceteam_lib::sync::manifest::{sha256_hex, ManifestV1};
use traceteam_lib::sync::phone_client::{
    active_version_paths, clear_session, load_session, pair_and_save, read_copy_file,
    read_published_pair, read_stored_copy_json, read_sync_meta, refresh_copy, save_session,
    session_account, set_publish_fault, PhoneSession, PhoneSyncMeta, PublishFault,
    PHONE_ACTIVE_FILE, PHONE_META_FILE, PHONE_VERSIONS_DIR,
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
    let mut workspace: SnapshotV1 = serde_json::from_str(include_str!("../../tests/fixtures/contracts/snapshot-v1.json")).unwrap();
    workspace.payload["datasetId"] = "dataset-1".into();
    workspace.payload["generationId"] = generation.into();
    workspace.payload["rev"] = rev.into();
    SnapshotV1 {
        schema_version: 1,
        server_id: "srv-1".to_string(),
        dataset_id: "dataset-1".to_string(),
        generation_id: generation.to_string(),
        rev,
        created_at: "2026-12-09T10:00:00Z".to_string(),
        as_of_day: "2026-12-09".to_string(),
        payload: workspace.payload,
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
        anchor: Some("2026-12-01".to_string()),
        theme: "dark".to_string(),
    };
    let text = serde_json::to_string(&config).unwrap();
    write_atomic(&path, &text).expect("written");
    let stored: PhoneConfig = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(stored, config);
    // The configuration of the previous version without the anchor stays readable (R16).
    let legacy = r#"{"view":"week","employeeId":"emp-1","day":"2026-12-09","theme":"dark"}"#;
    let old: PhoneConfig = serde_json::from_str(legacy).unwrap();
    assert_eq!(old.anchor, None);
    assert_eq!(old.day.as_deref(), Some("2026-12-09"));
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
        config: Arc::new(Mutex::new(PhoneConfig::default())),
        refresh_gate: Arc::new(Mutex::new(())),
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

fn snapshot_for(server_id: &str, rev: i64, generation: &str) -> SnapshotV1 {
    let mut snap = snapshot(rev, generation);
    snap.server_id = server_id.to_string();
    snap
}

fn wait_for_service(server_id: &str, port: u16, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        let found = traceteam_lib::sync::discovery::browse(300);
        if found
            .iter()
            .any(|service| service.server_id.as_deref() == Some(server_id) && service.port == port)
        {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
    }
}

#[test]
fn r13_phone_finds_the_same_computer_after_restart_on_another_address() {
    let server_id = format!("srv-r13-{}-move1", std::process::id());
    let store = MemoryStore::default();
    let data = SnapshotData::from_snapshot(snapshot_for(&server_id, 1, "generation-1"));
    let state = Arc::new(
        SyncState::new(
            data,
            Some(server_id.clone()),
            Some(Box::new(|| 1_700_000_000)),
        )
        .expect("state"),
    );
    let server1 = state.start_server("127.0.0.1:0").expect("server1");
    state.set_endpoint("127.0.0.1", server1.addr.port());
    let dir = temp_dir("r13-move");
    let view = state.start_pairing();
    pair_and_save(&store, &dir, &view.qr, Some(&server_id)).expect("paired");
    let copy_path = dir.join("phone-copy.json");
    let meta_path = dir.join(PHONE_META_FILE);
    let first = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_100)
        .expect("first copy");
    assert_eq!(first.rev, 1);

    // The stored address becomes stale: another IP and after the restart another port.
    let mut session = load_session(&store, &dir).unwrap().unwrap();
    let old_port = session.port;
    session.host = "127.0.0.2".to_string();
    save_session(&store, &dir, &session).unwrap();

    let server2 = state.start_server("127.0.0.1:0").expect("server2");
    let new_port = server2.addr.port();
    assert_ne!(new_port, old_port);
    drop(server1);
    state.set_endpoint("127.0.0.1", new_port);
    let announcer = Announcer::new();
    announcer
        .start(&server_id, "127.0.0.1", new_port)
        .expect("announcement starts");
    assert!(
        wait_for_service(&server_id, new_port, Duration::from_secs(4)),
        "the service is discovered"
    );
    state.update_snapshot(snapshot_for(&server_id, 2, "generation-1"));

    let second = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_200)
        .expect("reconnected without a manual address");
    assert_eq!(second.rev, 2);
    let copy = read_copy_file(&copy_path).expect("stored copy");
    assert_eq!(copy.rev, 2);
    let moved = load_session(&store, &dir).unwrap().unwrap();
    assert_eq!(moved.host, "127.0.0.1");
    assert_eq!(moved.port, new_port);
    // The pairing trust is not reset.
    assert_eq!(moved.server_id, server_id);
    assert_eq!(moved.device_id, session.device_id);
    assert_eq!(moved.token, session.token);
    assert_eq!(read_sync_meta(&meta_path).unwrap().last_success_at, 1_700_000_200);

    announcer.stop();
    let _ = server2;
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn r15_interrupted_publication_keeps_the_previous_consistent_pair() {
    let store = MemoryStore::default();
    let (state, server) = server_with_snapshot(snapshot(1, "generation-1"));
    let (dir, copy_path, meta_path) = paired_dir("r15-faults", &state, &store);
    let first = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_100)
        .expect("first copy");
    assert!(first.changed);
    let (before_copy, before_meta, _) =
        read_published_pair(&copy_path, &meta_path).expect("initial pair");
    assert_eq!(before_copy.rev, 1);
    let pointer_path = dir.join(PHONE_ACTIVE_FILE);
    let pointer_before = std::fs::read_to_string(&pointer_path).expect("pointer");
    let previous_version: String = serde_json::from_str::<serde_json::Value>(&pointer_before)
        .unwrap()
        .get("version")
        .and_then(|value| value.as_str())
        .unwrap()
        .to_string();

    state.update_snapshot(snapshot(2, "generation-1"));
    for (index, fault) in [
        PublishFault::AfterCopyFile,
        PublishFault::AfterMetaFile,
        PublishFault::BeforePointerRename,
    ]
    .into_iter()
    .enumerate()
    {
        set_publish_fault(Some(fault));
        let error = refresh_copy(
            &store,
            &dir,
            &copy_path,
            &meta_path,
            false,
            1_700_000_200 + index as u64,
        )
        .unwrap_err();
        set_publish_fault(None);
        assert_eq!(error.code, "COPY_IO_FAILED", "fault {fault:?}");
        // The active pointer is not switched: the reader sees the previous
        // pair with matching generation, revision, day, time and content.
        assert_eq!(std::fs::read_to_string(&pointer_path).unwrap(), pointer_before);
        let (copy, meta, _) =
            read_published_pair(&copy_path, &meta_path).expect("previous pair stays consistent");
        assert_eq!(copy.rev, before_copy.rev);
        assert_eq!(copy.generation_id, "generation-1");
        assert_eq!(meta.rev, before_meta.rev);
        assert_eq!(meta.generation_id, before_meta.generation_id);
        assert_eq!(meta.as_of_day, before_meta.as_of_day);
        assert_eq!(meta.last_success_at, before_meta.last_success_at);
    }

    // A real input/output failure: the temporary pointer path is occupied by
    // a directory, so the switch cannot be written after the pair is prepared.
    std::fs::create_dir_all(dir.join(format!("{PHONE_ACTIVE_FILE}.tmp"))).unwrap();
    let failed = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_250)
        .unwrap_err();
    assert_eq!(failed.code, "COPY_FAILED");
    let (copy, meta, _) = read_published_pair(&copy_path, &meta_path).expect("old pair intact");
    assert_eq!(copy.rev, 1);
    assert_eq!(meta.rev, 1);
    assert_eq!(meta.last_success_at, 1_700_000_100);
    let _ = std::fs::remove_dir_all(dir.join(format!("{PHONE_ACTIVE_FILE}.tmp")));

    // After the failure is gone the new version is published as one pair and
    // the previous good pair is not deleted.
    let published = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_300)
        .expect("published");
    assert!(published.changed);
    assert!(published.copy_json.is_some());
    let (copy, meta, text) = read_published_pair(&copy_path, &meta_path).expect("new pair");
    assert_eq!(copy.rev, 2);
    assert_eq!(meta.rev, 2);
    assert_eq!(meta.generation_id, "generation-1");
    assert_eq!(meta.as_of_day, "2026-12-09");
    assert_eq!(meta.last_success_at, 1_700_000_300);
    assert_eq!(meta.snapshot_sha256, state.manifest().sha256);
    assert_eq!(meta.snapshot_size, state.manifest().size);
    assert_eq!(meta.copy_sha256, sha256_hex(text.as_bytes()));
    let versions = dir.join(PHONE_VERSIONS_DIR);
    assert!(versions.join(format!("{previous_version}.copy.json")).exists());
    assert!(versions.join(format!("{previous_version}.meta.json")).exists());

    // A refused generation change keeps the previous copy and metadata.
    let pointer_after = std::fs::read_to_string(&pointer_path).unwrap();
    state.update_snapshot(snapshot(1, "generation-2"));
    let refused = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_400)
        .unwrap_err();
    assert_eq!(refused.code, "SNAPSHOT_GENERATION_CHANGED");
    assert_eq!(std::fs::read_to_string(&pointer_path).unwrap(), pointer_after);
    let (copy, meta, _) = read_published_pair(&copy_path, &meta_path).expect("old generation");
    assert_eq!(copy.generation_id, "generation-1");
    assert_eq!(copy.rev, 2);
    assert_eq!(meta.generation_id, "generation-1");
    assert_eq!(meta.last_success_at, 1_700_000_300);

    let _ = server;
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn r15_legacy_pair_without_pointer_is_readable_and_upgraded() {
    let dir = temp_dir("r15-legacy");
    let copy_path = dir.join("phone-copy.json");
    let meta_path = dir.join(PHONE_META_FILE);
    let legacy = snapshot(7, "generation-1");
    std::fs::write(&copy_path, serde_json::to_string(&legacy).unwrap()).unwrap();
    let legacy_meta = PhoneSyncMeta {
        last_success_at: 1_700_000_050,
        rev: 7,
        generation_id: "generation-1".to_string(),
        as_of_day: "2026-12-09".to_string(),
        server_name: "srv".to_string(),
        ..Default::default()
    };
    std::fs::write(&meta_path, serde_json::to_string(&legacy_meta).unwrap()).unwrap();
    assert!(!dir.join(PHONE_ACTIVE_FILE).exists());

    // The pair of files of the previous version stays readable without the
    // pointer; the metadata of the old format parses with default fields.
    let (copy, meta, text) = read_published_pair(&copy_path, &meta_path).expect("legacy pair");
    assert_eq!(copy.rev, 7);
    assert_eq!(meta.last_success_at, 1_700_000_050);
    assert_eq!(meta.rev, 7);
    assert_eq!(read_stored_copy_json(&copy_path).as_deref(), Some(text.as_str()));
    assert_eq!(read_copy_file(&copy_path).unwrap().rev, 7);
    assert_eq!(read_sync_meta(&meta_path).unwrap().rev, 7);

    // The next successful refresh upgrades the storage to the versioned pair.
    let store = MemoryStore::default();
    let (state, server) = server_with_snapshot(snapshot(8, "generation-1"));
    let view = state.start_pairing();
    pair_and_save(&store, &dir, &view.qr, Some("srv-1")).expect("paired");
    let refreshed = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_100)
        .expect("upgraded");
    assert!(refreshed.changed);
    assert_eq!(refreshed.rev, 8);
    assert!(dir.join(PHONE_ACTIVE_FILE).exists());
    let (copy, meta, _) = read_published_pair(&copy_path, &meta_path).expect("versioned pair");
    assert_eq!(copy.rev, 8);
    assert_eq!(meta.rev, 8);
    assert_eq!(meta.last_success_at, 1_700_000_100);
    assert_eq!(meta.snapshot_sha256, state.manifest().sha256);

    let _ = server;
    let _ = std::fs::remove_dir_all(&dir);
}

fn version_files(dir: &std::path::Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir.join(PHONE_VERSIONS_DIR))
        .map(|entries| {
            entries
                .flatten()
                .map(|entry| entry.file_name().to_string_lossy().to_string())
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    names
}

fn snapshot_get_count(state: &Arc<SyncState>) -> usize {
    state
        .logs()
        .iter()
        .filter(|line| line.contains("route=/v1/snapshot status=200"))
        .count()
}

fn manifest_get_count(state: &Arc<SyncState>) -> usize {
    state
        .logs()
        .iter()
        .filter(|line| line.contains("route=/v1/manifest status=200"))
        .count()
}

#[test]
fn r25_hundred_unchanged_polls_do_not_download_or_rewrite_the_copy() {
    let store = MemoryStore::default();
    let (state, server) = server_with_snapshot(snapshot(1, "generation-1"));
    let (dir, copy_path, meta_path) = paired_dir("r25-polls", &state, &store);
    let first = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_100)
        .expect("first copy");
    assert!(first.changed);
    assert!(first.copy_json.is_some());
    let pointer_path = dir.join(PHONE_ACTIVE_FILE);
    let pointer_before = std::fs::read_to_string(&pointer_path).expect("pointer");
    let versions_before = version_files(&dir);
    let (_, meta_before, text_before) =
        read_published_pair(&copy_path, &meta_path).expect("initial pair");
    let confirmed_before = state.last_success_at();
    assert_eq!(state.confirmed_rev(), Some(1));
    let snapshot_before = snapshot_get_count(&state);
    let manifest_before = manifest_get_count(&state);

    for index in 0..100u64 {
        let polled = refresh_copy(
            &store,
            &dir,
            &copy_path,
            &meta_path,
            false,
            1_700_000_200 + index,
        )
        .expect("poll");
        assert!(!polled.changed);
        assert!(polled.copy_json.is_none(), "the JSON is not sent back to the interface");
        assert_eq!(polled.rev, 1);
        assert_eq!(polled.last_success_at, 1_700_000_100);
        assert_eq!(polled.generation_id, "generation-1");
        assert_eq!(polled.as_of_day, "2026-12-09");
    }
    // 100 polls: zero snapshot body downloads, zero rewrites of the copy and
    // of the pointer, zero new version files.
    assert_eq!(snapshot_get_count(&state) - snapshot_before, 0);
    assert_eq!(manifest_get_count(&state) - manifest_before, 100);
    assert_eq!(std::fs::read_to_string(&pointer_path).unwrap(), pointer_before);
    assert_eq!(version_files(&dir), versions_before);
    let (_, meta_after, text_after) =
        read_published_pair(&copy_path, &meta_path).expect("pair after polls");
    assert_eq!(text_after, text_before);
    assert_eq!(meta_after.last_success_at, meta_before.last_success_at);
    assert_eq!(meta_after.rev, meta_before.rev);
    assert_eq!(meta_after.copy_sha256, meta_before.copy_sha256);
    // The confirmation of the unchanged polls is idempotent for the same
    // device and does not move the confirmed delivery (R14).
    assert_eq!(state.last_success_at(), confirmed_before);
    assert_eq!(state.confirmed_rev(), Some(1));

    let _ = server;
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn r25_corrupted_copy_is_repaired_and_new_revision_is_downloaded_once() {
    let store = MemoryStore::default();
    let (state, server) = server_with_snapshot(snapshot(1, "generation-1"));
    let (dir, copy_path, meta_path) = paired_dir("r25-repair", &state, &store);
    refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_100).expect("first");
    let (active_copy, _) = active_version_paths(&copy_path).expect("active pair");
    std::fs::write(&active_copy, b"{ torn").unwrap();
    assert!(read_published_pair(&copy_path, &meta_path).is_none());

    let before_repair = snapshot_get_count(&state);
    let repaired = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_200)
        .expect("repaired");
    assert!(repaired.changed);
    assert!(repaired.copy_json.is_some());
    assert_eq!(repaired.rev, 1);
    assert_eq!(snapshot_get_count(&state) - before_repair, 1);
    let (copy, meta, _) = read_published_pair(&copy_path, &meta_path).expect("repaired pair");
    assert_eq!(copy.rev, 1);
    assert_eq!(meta.last_success_at, 1_700_000_200);
    assert_eq!(meta.snapshot_sha256, state.manifest().sha256);

    // A new revision is downloaded once: the following poll sees the
    // unchanged version and does not request the body again.
    state.update_snapshot(snapshot(2, "generation-1"));
    let before_change = snapshot_get_count(&state);
    let changed = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_300)
        .expect("new revision");
    assert!(changed.changed);
    assert!(changed.copy_json.is_some());
    assert_eq!(changed.rev, 2);
    let unchanged = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_400)
        .expect("same revision");
    assert!(!unchanged.changed);
    assert!(unchanged.copy_json.is_none());
    assert_eq!(snapshot_get_count(&state) - before_change, 1);

    // The change of the generation still asks for the confirmation and keeps
    // the old copy.
    state.update_snapshot(snapshot(1, "generation-2"));
    let refused = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_500)
        .unwrap_err();
    assert_eq!(refused.code, "SNAPSHOT_GENERATION_CHANGED");
    let (copy, meta, _) = read_published_pair(&copy_path, &meta_path).expect("old pair");
    assert_eq!(copy.generation_id, "generation-1");
    assert_eq!(copy.rev, 2);
    assert_eq!(meta.generation_id, "generation-1");

    let _ = server;
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn r25_concurrent_polls_download_a_new_revision_once() {
    let store = MemoryStore::default();
    let (state, server) = server_with_snapshot(snapshot(1, "generation-1"));
    let (dir, copy_path, meta_path) = paired_dir("r25-concurrent", &state, &store);
    refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_100).expect("first");
    state.update_snapshot(snapshot(2, "generation-1"));
    let before = snapshot_get_count(&state);
    let barrier = Arc::new(std::sync::Barrier::new(2));
    let results: Vec<_> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..2u64)
            .map(|index| {
                let barrier = Arc::clone(&barrier);
                let store = &store;
                let dir = &dir;
                let copy_path = &copy_path;
                let meta_path = &meta_path;
                scope.spawn(move || {
                    barrier.wait();
                    refresh_copy(
                        store,
                        dir,
                        copy_path,
                        meta_path,
                        false,
                        1_700_000_300 + index,
                    )
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|handle| handle.join().expect("thread"))
            .collect()
    });
    assert!(results.iter().all(|result| result.is_ok()));
    let changed: Vec<_> = results
        .iter()
        .filter_map(|result| result.as_ref().ok())
        .filter(|refresh| refresh.changed)
        .collect();
    assert_eq!(changed.len(), 1, "the new revision is published once");
    assert_eq!(snapshot_get_count(&state) - before, 1);
    let (copy, meta, _) = read_published_pair(&copy_path, &meta_path).expect("published pair");
    assert_eq!(copy.rev, 2);
    assert_eq!(meta.rev, 2);

    let _ = server;
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn r14_interrupted_before_publication_does_not_confirm_the_delivery() {
    let store = MemoryStore::default();
    let (state, server) = server_with_snapshot(snapshot(1, "generation-1"));
    let (dir, copy_path, meta_path) = paired_dir("r14-interrupt", &state, &store);
    let first = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_100)
        .expect("first copy");
    assert_eq!(first.rev, 1);
    assert_eq!(state.confirmed_rev(), Some(1));
    let confirmed_time = state.last_success_at();
    let manifest_before = manifest_get_count(&state);
    let snapshot_before = snapshot_get_count(&state);

    state.update_snapshot(snapshot(2, "generation-1"));
    // The manifest and the snapshot are transferred, but the publication is
    // interrupted: the phone has no saved copy of the new revision and sends
    // no confirmation.
    set_publish_fault(Some(PublishFault::BeforePointerRename));
    let failed = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_200)
        .unwrap_err();
    set_publish_fault(None);
    assert_eq!(failed.code, "COPY_IO_FAILED");
    assert_eq!(manifest_get_count(&state) - manifest_before, 1);
    assert_eq!(snapshot_get_count(&state) - snapshot_before, 1);
    assert_eq!(state.confirmed_rev(), Some(1));
    assert_eq!(state.last_success_at(), confirmed_time);
    let (copy, _, _) = read_published_pair(&copy_path, &meta_path).expect("old pair");
    assert_eq!(copy.rev, 1);

    // After the retry the copy is published and confirmed.
    let retried = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_300)
        .expect("retried");
    assert!(retried.changed);
    assert_eq!(retried.rev, 2);
    assert_eq!(state.confirmed_rev(), Some(2));

    let _ = server;
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn r13_foreign_service_is_rejected_and_the_trusted_address_stays() {
    let server_id = format!("srv-r13-{}-frgn1", std::process::id());
    let store = MemoryStore::default();
    let state = Arc::new(
        SyncState::new(
            SnapshotData::from_snapshot(snapshot_for(&server_id, 1, "generation-1")),
            Some(server_id.clone()),
            Some(Box::new(|| 1_700_000_000)),
        )
        .expect("state"),
    );
    let server1 = state.start_server("127.0.0.1:0").expect("server1");
    state.set_endpoint("127.0.0.1", server1.addr.port());
    let dir = temp_dir("r13-foreign");
    let view = state.start_pairing();
    pair_and_save(&store, &dir, &view.qr, Some(&server_id)).expect("paired");
    let copy_path = dir.join("phone-copy.json");
    let meta_path = dir.join(PHONE_META_FILE);
    refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_100).expect("first");
    let session_before = load_session(&store, &dir).unwrap().unwrap();
    drop(server1);

    // Another computer announces another identity: it is ignored by the
    // identifier of the trusted server.
    let other_id = format!("srv-r13-{}-othr1", std::process::id());
    let other_state = Arc::new(
        SyncState::new(
            SnapshotData::from_snapshot(snapshot_for(&other_id, 9, "generation-1")),
            Some(other_id.clone()),
            Some(Box::new(|| 1_700_000_000)),
        )
        .expect("other state"),
    );
    let other_server = other_state.start_server("127.0.0.1:0").expect("other server");
    other_state.set_endpoint("127.0.0.1", other_server.addr.port());
    let announcer = Announcer::new();
    announcer
        .start(&other_id, "127.0.0.1", other_server.addr.port())
        .expect("other announcement");
    assert!(wait_for_service(
        &other_id,
        other_server.addr.port(),
        Duration::from_secs(4)
    ));
    let error = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_200)
        .unwrap_err();
    assert_eq!(error.code, "NETWORK_ERROR");
    let after = load_session(&store, &dir).unwrap().unwrap();
    assert_eq!(after.host, session_before.host);
    assert_eq!(after.port, session_before.port);
    let (copy, _, _) = read_published_pair(&copy_path, &meta_path).expect("copy");
    assert_eq!(copy.rev, 1);
    announcer.stop();
    drop(other_server);

    // An impostor announces the same server identifier but has another
    // certificate: the pinned identity rejects it before the stored address
    // is updated.
    let fake_state = Arc::new(
        SyncState::new(
            SnapshotData::from_snapshot(snapshot_for(&server_id, 5, "generation-1")),
            Some(server_id.clone()),
            Some(Box::new(|| 1_700_000_000)),
        )
        .expect("fake state"),
    );
    let fake_server = fake_state.start_server("127.0.0.1:0").expect("fake server");
    fake_state.set_endpoint("127.0.0.1", fake_server.addr.port());
    let announcer = Announcer::new();
    announcer
        .start(&server_id, "127.0.0.1", fake_server.addr.port())
        .expect("fake announcement");
    assert!(wait_for_service(
        &server_id,
        fake_server.addr.port(),
        Duration::from_secs(4)
    ));
    let error = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_300)
        .unwrap_err();
    assert_eq!(error.code, "TLS_FAILED");
    let after = load_session(&store, &dir).unwrap().unwrap();
    assert_eq!(after.host, session_before.host);
    assert_eq!(after.port, session_before.port);
    let (copy, _, _) = read_published_pair(&copy_path, &meta_path).expect("copy");
    assert_eq!(copy.rev, 1);
    announcer.stop();

    let _ = fake_server;
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn r13_without_discovery_the_offline_copy_and_session_stay() {
    let server_id = format!("srv-r13-{}-ofll1", std::process::id());
    let store = MemoryStore::default();
    let state = Arc::new(
        SyncState::new(
            SnapshotData::from_snapshot(snapshot_for(&server_id, 1, "generation-1")),
            Some(server_id.clone()),
            Some(Box::new(|| 1_700_000_000)),
        )
        .expect("state"),
    );
    let server = state.start_server("127.0.0.1:0").expect("server");
    state.set_endpoint("127.0.0.1", server.addr.port());
    let dir = temp_dir("r13-offline");
    let view = state.start_pairing();
    pair_and_save(&store, &dir, &view.qr, Some(&server_id)).expect("paired");
    let copy_path = dir.join("phone-copy.json");
    let meta_path = dir.join(PHONE_META_FILE);
    refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_100).expect("first");
    let session_before = load_session(&store, &dir).unwrap().unwrap();
    drop(server);

    // No service is announced (the search is unavailable): the error is
    // reported, while the session and the offline copy stay readable.
    let error = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_200)
        .unwrap_err();
    assert_eq!(error.code, "NETWORK_ERROR");
    let after = load_session(&store, &dir).unwrap().expect("session stays");
    assert_eq!(after.host, session_before.host);
    assert_eq!(after.port, session_before.port);
    let (copy, meta, _) = read_published_pair(&copy_path, &meta_path).expect("offline copy");
    assert_eq!(copy.rev, 1);
    assert_eq!(meta.last_success_at, 1_700_000_100);
    assert_eq!(read_copy_file(&copy_path).unwrap().rev, 1);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn r13_revoked_device_is_not_reconnected_after_a_move() {
    let server_id = format!("srv-r13-{}-revk1", std::process::id());
    let store = MemoryStore::default();
    let state = Arc::new(
        SyncState::new(
            SnapshotData::from_snapshot(snapshot_for(&server_id, 1, "generation-1")),
            Some(server_id.clone()),
            Some(Box::new(|| 1_700_000_000)),
        )
        .expect("state"),
    );
    let server1 = state.start_server("127.0.0.1:0").expect("server1");
    state.set_endpoint("127.0.0.1", server1.addr.port());
    let dir = temp_dir("r13-revoke");
    let view = state.start_pairing();
    let summary = pair_and_save(&store, &dir, &view.qr, Some(&server_id)).expect("paired");
    let copy_path = dir.join("phone-copy.json");
    let meta_path = dir.join(PHONE_META_FILE);
    refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_100).expect("first");
    let session_before = load_session(&store, &dir).unwrap().unwrap();

    let server2 = state.start_server("127.0.0.1:0").expect("server2");
    let new_port = server2.addr.port();
    drop(server1);
    state.set_endpoint("127.0.0.1", new_port);
    assert!(state.revoke_device(&summary.device_id));
    let announcer = Announcer::new();
    announcer
        .start(&server_id, "127.0.0.1", new_port)
        .expect("announcement");
    assert!(wait_for_service(&server_id, new_port, Duration::from_secs(4)));
    state.update_snapshot(snapshot_for(&server_id, 2, "generation-1"));

    let error = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_200)
        .unwrap_err();
    assert_eq!(error.code, "DEVICE_REVOKED");
    let after = load_session(&store, &dir).unwrap().unwrap();
    assert_eq!(after.host, session_before.host);
    assert_eq!(after.port, session_before.port);
    let (copy, meta, _) = read_published_pair(&copy_path, &meta_path).expect("copy stays");
    assert_eq!(copy.rev, 1);
    assert_eq!(meta.last_success_at, 1_700_000_100);
    announcer.stop();

    let _ = server2;
    let _ = std::fs::remove_dir_all(&dir);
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
    let (active_copy, active_meta) = active_version_paths(&copy_path).expect("active pair");
    assert!(!std::fs::read_to_string(&active_copy).unwrap().contains(&session.token));
    assert!(!std::fs::read_to_string(&active_meta).unwrap().contains(&session.token));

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

#[test]
fn r22_phone_opens_only_the_validated_jira_link_of_the_stored_copy() {
    let dir = temp_dir("r22-jira");
    let copy_path = dir.join("phone-copy.json");
    let meta_path = dir.join(PHONE_META_FILE);
    let mut snap = snapshot(12, "generation-1");
    snap.payload = serde_json::json!({
        "schemaVersion": 1,
        "asOfDay": "2026-12-09",
        "settings": { "jiraBaseUrl": "https://jira.example.com/jira/" },
    });
    std::fs::write(&copy_path, serde_json::to_string(&snap).unwrap()).unwrap();

    // The configured base comes from the saved copy, the key is validated and
    // only the canonical link of this server reaches the opener.
    let mut opened: Vec<String> = Vec::new();
    let url = open_jira_for_phone(&copy_path, &meta_path, "tt-127", |link| {
        opened.push(link.to_string());
        Ok(())
    })
    .expect("opened");
    assert_eq!(url, "https://jira.example.com/jira/browse/TT-127");
    assert_eq!(opened, vec![url]);

    // An arbitrary string is not a key and never reaches the opener.
    opened.clear();
    let bad_key = open_jira_for_phone(&copy_path, &meta_path, "javascript:alert(1)", |link| {
        opened.push(link.to_string());
        Ok(())
    })
    .unwrap_err();
    assert_eq!(bad_key.code, "INVALID_ISSUE_KEY");
    assert!(opened.is_empty());

    // An unsafe address in the copy is refused before opening.
    snap.payload = serde_json::json!({
        "schemaVersion": 1,
        "asOfDay": "2026-12-09",
        "settings": { "jiraBaseUrl": "javascript://evil" },
    });
    std::fs::write(&copy_path, serde_json::to_string(&snap).unwrap()).unwrap();
    opened.clear();
    let bad_base = open_jira_for_phone(&copy_path, &meta_path, "TT-127", |link| {
        opened.push(link.to_string());
        Ok(())
    })
    .unwrap_err();
    assert_eq!(bad_base.code, "INVALID_JIRA_BASE");
    assert!(opened.is_empty());

    // The failure of the browser opener is reported honestly.
    snap.payload = serde_json::json!({
        "schemaVersion": 1,
        "asOfDay": "2026-12-09",
        "settings": { "jiraBaseUrl": "https://jira.example.com" },
    });
    std::fs::write(&copy_path, serde_json::to_string(&snap).unwrap()).unwrap();
    let failed = open_jira_for_phone(&copy_path, &meta_path, "TT-127", |_| Err("no browser".to_string()))
        .unwrap_err();
    assert_eq!(failed.code, "OPEN_FAILED");

    // Without the stored copy there is no configured base at all.
    std::fs::remove_file(&copy_path).unwrap();
    opened.clear();
    let missing = open_jira_for_phone(&copy_path, &meta_path, "TT-127", |link| {
        opened.push(link.to_string());
        Ok(())
    })
    .unwrap_err();
    assert_eq!(missing.code, "JIRA_NOT_CONFIGURED");
    assert!(opened.is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn g05_wrong_payload_preserves_active_version() {
    use traceteam_lib::sync::phone_client::{publish_snapshot_version, read_copy_file, PhoneSyncMeta};
    let dir = temp_dir("g05");
    let path = dir.join("phone.json");
    let publish = |s: &SnapshotV1| publish_snapshot_version(&path, s, &serde_json::to_string(s).unwrap(), PhoneSyncMeta::default());
    publish(&snapshot(1, "g")).unwrap();
    for (field, value) in [("cycles", serde_json::json!({})), ("tasks", serde_json::json!([null])),
                           ("asOfDay", "2026-12-08".into()), ("rev", 1.into())] {
        let mut bad = snapshot(2, "g");
        bad.payload[field] = value;
        assert!(publish(&bad).is_err());
        assert_eq!(read_copy_file(&path).unwrap().rev, 1);
    }
    std::fs::remove_dir_all(dir).unwrap();
}
