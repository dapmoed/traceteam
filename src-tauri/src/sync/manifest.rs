//! The manifest of the snapshot (T35, C6).
//!
//! The manifest repeats the identifiers of the snapshot, the size of the
//! transmitted bytes and their checksum. The receiver compares the manifest
//! with the bytes before it reads the snapshot.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// The version of the format of the manifest.
pub const MANIFEST_SCHEMA_VERSION: u8 = 1;

/// The manifest of one snapshot.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ManifestV1 {
    pub schema_version: u8,
    pub server_id: String,
    pub dataset_id: String,
    pub generation_id: String,
    pub rev: i64,
    pub created_at: String,
    /// The size of the transmitted bytes.
    pub size: u64,
    /// The checksum of the transmitted bytes.
    pub sha256: String,
}

/// The checksum of the bytes in the hexadecimal form.
pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn t35_the_checksum_is_stable() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(sha256_hex(b"a"), sha256_hex(b"a"));
        assert_ne!(sha256_hex(b"a"), sha256_hex(b"b"));
    }
}
