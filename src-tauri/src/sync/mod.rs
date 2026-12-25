//! Protected local-network delivery and pairing (C6, T06).
pub mod commands;
pub mod devices;
#[cfg(desktop)]
pub mod discovery;
pub mod identity;
pub mod manifest;
pub mod pairing;
pub mod phone_client;
#[cfg(desktop)]
pub mod server;
pub mod snapshot;

pub use manifest::{sha256_hex, ManifestV1, MANIFEST_SCHEMA_VERSION};
pub use pairing::{
    fetch_manifest, fetch_snapshot_bytes, pair_device, DeviceSummary, PairedDevice,
    PairingPayload, PairingView, SnapshotData, SyncError, SyncServer, SyncState,
    PROTOCOL_VERSION,
};
#[cfg(desktop)]
pub use snapshot::build_snapshot;
pub use snapshot::{
    decode_snapshot, encode_snapshot, manifest_of, read_only_payload, read_only_payload_value,
    strip_trash, validate_snapshot, SnapshotError, SnapshotV1, TrustedSource, ValidatedSnapshot,
    COMPRESSION_THRESHOLD, MAX_UNPACKED_BYTES, SNAPSHOT_SCHEMA_VERSION,
};
