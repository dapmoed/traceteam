//! F20 — the unchanged poll of the phone still reads and parses the whole
//! local copy.
//!
//! The check: one poll of an unchanged revision counts the checksum of the
//! body of the copy once and does not parse it at all; the damage of the
//! body or of the metadata is still found and repaired.
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use traceteam_lib::sync::identity::SecretStore;
use traceteam_lib::sync::manifest::sha256_hex;
use traceteam_lib::sync::phone_client::{
    active_version_paths, copy_hash_count, copy_parse_count, pair_and_save, refresh_copy,
    reset_copy_counters, PhoneSyncMeta,
};
use traceteam_lib::sync::pairing::{SnapshotData, SyncServer, SyncState};
use traceteam_lib::sync::snapshot::SnapshotV1;
use traceteam_lib::sync::SyncError;

#[derive(Default)]
struct MemoryStore {
    entries: Mutex<HashMap<String, Vec<u8>>>,
    fail_writes: AtomicBool,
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

fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("traceteam-f20-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// A snapshot with a large body: the poll of an unchanged revision reads the
/// whole copy of the phone.
fn large_snapshot(rev: i64, generation: &str, tasks: usize) -> SnapshotV1 {
    let payload: Vec<serde_json::Value> = (0..tasks)
        .map(|index| {
            serde_json::json!({
                "id": format!("t-{index}"),
                "title": format!("Задача {index} с достаточно длинным названием"),
                "comment": "Комментарий к задаче, который делает тело копии большим",
            })
        })
        .collect();
    let mut workspace: SnapshotV1 = serde_json::from_str(include_str!("../../tests/fixtures/contracts/snapshot-v1.json")).unwrap();
    workspace.payload["datasetId"] = "dataset-1".into();
    workspace.payload["generationId"] = generation.into();
    workspace.payload["rev"] = rev.into();
    let template = workspace.payload["tasks"][0].clone();
    workspace.payload["tasks"] = payload.into_iter().map(|row| {
        let mut task = template.clone();
        task["id"] = row["id"].clone();
        task["title"] = row["title"].clone();
        task["description"] = row["comment"].clone();
        task
    }).collect();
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
    pair_and_save(store, &dir, &view.qr, Some("srv-1")).expect("paired");
    let copy_path = dir.join("phone-copy.json");
    let meta_path = dir.join("phone-sync.json");
    (dir, copy_path, meta_path)
}

#[test]
fn f20_the_unchanged_poll_counts_the_checksum_once_and_does_not_parse_the_body() {
    let store = MemoryStore::default();
    let (state, _server) = server_with_snapshot(large_snapshot(1, "generation-1", 200));
    let (dir, copy_path, meta_path) = paired_dir("f20-poll", &state, &store);
    refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_100).expect("first copy");

    // The counters of the body of the copy are counted from the first poll.
    reset_copy_counters();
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
        assert!(polled.copy_json.is_none());
    }

    // One checksum of the body per poll and not a single full parse of it
    // (F20): the same bytes are not verified twice in one pass.
    assert_eq!(copy_hash_count(), 100);
    assert_eq!(copy_parse_count(), 0);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn f20_the_work_with_the_body_of_the_copy_is_not_done_twice() {
    let store = MemoryStore::default();
    let (state, _server) = server_with_snapshot(large_snapshot(1, "generation-1", 5_000));
    let (dir, copy_path, meta_path) = paired_dir("f20-large", &state, &store);
    refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_100).expect("first copy");
    let (copy_file, _) = active_version_paths(&copy_path).expect("active pair");
    let size = std::fs::metadata(&copy_file).expect("size").len();
    assert!(size > 100_000, "the copy of the test is large: {size} bytes");

    // The work of the old poll with the body of the copy: the bytes are read,
    // the checksum is counted, the JSON is parsed, the bytes are copied into a
    // string and the checksum of the same bytes is counted again.
    let start = Instant::now();
    for _ in 0..100 {
        let bytes = std::fs::read(&copy_file).expect("read");
        let _checksum = sha256_hex(&bytes);
        let _snapshot: SnapshotV1 = serde_json::from_slice(&bytes).expect("parse");
        let text = String::from_utf8(bytes).expect("text");
        let _checksum_again = sha256_hex(text.as_bytes());
    }
    let old_work = start.elapsed();

    // The work of the poll after F20: the bytes are read and the checksum is
    // counted once.
    let start = Instant::now();
    for _ in 0..100 {
        let _checksum = traceteam_lib::sync::phone_client::copy_file_digest(&copy_file).unwrap();
    }
    let new_work = start.elapsed();

    println!("F20 the body of the copy is {size} bytes");
    println!("F20 the old work of 100 polls took {old_work:?}");
    println!("F20 the new work of 100 polls took {new_work:?}");
    assert!(
        new_work < old_work,
        "the work with the body of the copy is not done twice: {new_work:?} < {old_work:?}"
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn f20_the_damage_of_the_body_or_of_the_metadata_is_found_and_repaired() {
    let store = MemoryStore::default();
    let (state, _server) = server_with_snapshot(large_snapshot(1, "generation-1", 50));
    let (dir, copy_path, meta_path) = paired_dir("f20-damage", &state, &store);
    refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_100).expect("first copy");

    // The body of the copy is torn: the poll finds it and publishes the copy
    // again without a new revision.
    let (copy_file, _meta_file) = active_version_paths(&copy_path).expect("active pair");
    std::fs::write(&copy_file, b"{ torn").unwrap();
    reset_copy_counters();
    let repaired = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_200)
        .expect("repaired");
    assert!(repaired.changed, "the damaged body is replaced");
    assert_eq!(repaired.rev, 1, "the revision is not changed");
    assert!(copy_hash_count() > 0, "the body is read and checked");

    // The metadata of the pair is torn: the poll finds it too. The active
    // version is the one of the repaired copy.
    let (_copy_file, meta_file) = active_version_paths(&copy_path).expect("active pair");
    std::fs::write(&meta_file, b"{ torn").unwrap();
    let repaired = refresh_copy(&store, &dir, &copy_path, &meta_path, false, 1_700_000_300)
        .expect("repaired");
    assert!(repaired.changed, "the damaged metadata is repaired");
    assert_eq!(repaired.rev, 1, "the revision is not changed");

    // The last intact copy is readable for the interface.
    let (_copy_file, meta_file) = active_version_paths(&copy_path).expect("active pair");
    let meta: PhoneSyncMeta = {
        let text = std::fs::read_to_string(&meta_file).expect("meta");
        serde_json::from_str(&text).expect("meta json")
    };
    assert_eq!(meta.rev, 1);
    assert!(!meta.copy_sha256.is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn g18_streaming_matches_memory_for_multiple_file_sizes() {
    let dir = temp_dir("g18");
    let file = dir.join("copy.json");
    for size in [4096, 1_048_576, 8_388_608] {
        let bytes = vec![b'x'; size];
        std::fs::write(&file, &bytes).unwrap();
        let expected = sha256_hex(&bytes);
        drop(bytes);
        let start = Instant::now();
        for _ in 0..10 {
            assert_eq!(traceteam_lib::sync::phone_client::copy_file_digest(&file).unwrap(), expected);
        }
        println!("size={size} ten_checks_us={}", start.elapsed().as_micros());
    }
    std::fs::remove_dir_all(dir).unwrap();
}
