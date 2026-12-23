//! T37 — the phone: the local copy and the commands that are allowed.
//!
//! The copy is replaced as a whole and only after the check: the previous
//! copy survives a failed transfer.
use std::path::PathBuf;

use traceteam_lib::commands::phone::{
    is_allowed, write_atomic, PhoneConfig, PhoneState, ALLOWED_PHONE_COMMANDS,
};
use traceteam_lib::sync::manifest::{sha256_hex, ManifestV1};
use traceteam_lib::sync::snapshot::{encode_snapshot, manifest_of, SnapshotV1};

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
    // The commands that change the work data stay on the computer.
    for forbidden in [
        "apply_changes",
        "read_workspace",
        "export_files",
        "run_backup",
        "restore_backup",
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
