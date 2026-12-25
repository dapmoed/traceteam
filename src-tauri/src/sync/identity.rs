//! Local TLS identity: self-signed certificate, pin and pinned client verifier (C6, T06/T36).
//!
//! The public part of the identity (certificate, pin, server id) lives in the
//! file of the application. The private key is stored by the system secret
//! storage (Keychain / Credential Manager), never in the settings file or in a
//! backup (design §7, review #42). A legacy file that still contains the key
//! is migrated only after the key is read back from the system storage; when
//! the storage is unavailable the identity is left untouched and an explicit
//! error is returned — the trust is never rotated silently (review #41).
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rcgen::{CertificateParams, DistinguishedName, DnType, IsCa, KeyPair};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::CryptoProvider;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, ServerName, UnixTime};
use rustls::{ClientConfig, DigitallySignedStruct, Error as TlsError, ServerConfig, SignatureScheme};
use sha2::{Digest, Sha256};

use crate::sync::SyncError;

pub const SERVER_NAME: &str = "traceteam.local";

/// The name of the service in the system secret storage.
pub const SECRET_SERVICE: &str = "com.example.traceteam.sync";

// Keep the existing ring provider until the TLS provider migration is planned.
#[allow(deprecated)]
pub fn crypto_provider() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

/// Public certificate pin: SHA-256 of the DER certificate (base64url, no padding).
pub fn pin_of_der(cert_der: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(cert_der);
    URL_SAFE_NO_PAD.encode(hasher.finalize())
}

/// Storage of the secrets of the server identity.
///
/// Production uses the OS secret storage. Tests inject an isolated store, so
/// the checks never touch the keychain of the user.
pub trait SecretStore: Send + Sync {
    fn get(&self, account: &str) -> Result<Option<Vec<u8>>, SyncError>;
    fn set(&self, account: &str, value: &[u8]) -> Result<(), SyncError>;
    fn delete(&self, account: &str) -> Result<(), SyncError>;
}

#[cfg(any(target_os = "macos", target_os = "ios", target_os = "windows"))]
struct OsSecretStore;

#[cfg(any(target_os = "macos", target_os = "ios", target_os = "windows"))]
fn secret_store_error(err: keyring::Error) -> SyncError {
    // The text of the OS error never contains the secret itself.
    SyncError::new(
        "SECRET_STORE_UNAVAILABLE",
        format!("Системное хранилище секретов недоступно: {err}"),
    )
}

#[cfg(any(target_os = "macos", target_os = "ios", target_os = "windows"))]
impl SecretStore for OsSecretStore {
    fn get(&self, account: &str) -> Result<Option<Vec<u8>>, SyncError> {
        let entry = keyring::Entry::new(SECRET_SERVICE, account).map_err(secret_store_error)?;
        match entry.get_secret() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(err) => Err(secret_store_error(err)),
        }
    }

    fn set(&self, account: &str, value: &[u8]) -> Result<(), SyncError> {
        let entry = keyring::Entry::new(SECRET_SERVICE, account).map_err(secret_store_error)?;
        entry.set_secret(value).map_err(secret_store_error)
    }

    fn delete(&self, account: &str) -> Result<(), SyncError> {
        let entry = keyring::Entry::new(SECRET_SERVICE, account).map_err(secret_store_error)?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(err) => Err(secret_store_error(err)),
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "windows")))]
struct UnavailableSecretStore;

#[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "windows")))]
impl SecretStore for UnavailableSecretStore {
    fn get(&self, _account: &str) -> Result<Option<Vec<u8>>, SyncError> {
        Err(SyncError::new(
            "SECRET_STORE_UNAVAILABLE",
            "Системное хранилище секретов недоступно на этой платформе",
        ))
    }

    fn set(&self, _account: &str, _value: &[u8]) -> Result<(), SyncError> {
        self.get(_account).map(|_| ())
    }

    fn delete(&self, _account: &str) -> Result<(), SyncError> {
        self.get(_account).map(|_| ())
    }
}

fn default_store() -> Box<dyn SecretStore> {
    #[cfg(any(target_os = "macos", target_os = "ios", target_os = "windows"))]
    {
        Box::new(OsSecretStore)
    }
    #[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "windows")))]
    {
        Box::new(UnavailableSecretStore)
    }
}

/// The system secret storage of the platform (Keychain on macOS/iOS,
/// Credential Manager on Windows). On the platforms without a supported
/// system storage the store reports an explicit error instead of keeping a
/// secret in a plain file (design §7, review #42, #06).
pub fn system_secret_store() -> Box<dyn SecretStore> {
    default_store()
}

/// The public file of the identity. The private key is only present in files
/// written by builds before review #42 and is removed after the migration.
#[derive(Debug, Serialize, Deserialize)]
struct StoredIdentity {
    server_name: String,
    #[serde(default)]
    server_id: Option<String>,
    cert_der: Vec<u8>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    key_der: Vec<u8>,
    pin: String,
}

#[derive(Clone)]
pub struct ServerIdentity {
    /// The stable identifier of the server that the phone pins after pairing.
    pub server_id: String,
    pub server_name: String,
    pub cert_der: Vec<u8>,
    pub pin: String,
    key_der: Vec<u8>,
}

impl std::fmt::Debug for ServerIdentity {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ServerIdentity")
            .field("server_id", &self.server_id)
            .field("server_name", &self.server_name)
            .field("pin", &self.pin)
            .finish()
    }
}

fn new_server_id() -> String {
    format!("srv-{}", uuid::Uuid::new_v4())
}

/// The account of the identity in the system secret storage. It is derived
/// from the application data directory, so isolated profiles keep separate
/// entries and do not overwrite each other.
fn account_of(app_data_dir: &Path) -> String {
    let absolute = std::fs::canonicalize(app_data_dir).unwrap_or_else(|_| app_data_dir.to_path_buf());
    let hash = crate::sync::manifest::sha256_hex(absolute.to_string_lossy().as_bytes());
    format!("identity-{}", &hash[..32])
}

impl ServerIdentity {
    pub fn generate() -> Result<Self, SyncError> {
        Self::generate_with_server_id(&new_server_id())
    }

    pub fn generate_with_server_id(server_id: &str) -> Result<Self, SyncError> {
        if server_id.trim().is_empty() {
            return Err(SyncError::new("TLS_IDENTITY", "Пустой идентификатор сервера"));
        }
        let mut params = CertificateParams::new(vec![SERVER_NAME.to_string()])
            .map_err(|e| SyncError::new("TLS_IDENTITY", format!("Не удалось создать сертификат: {e}")))?;
        let mut dn = DistinguishedName::new();
        dn.push(DnType::CommonName, SERVER_NAME);
        params.distinguished_name = dn;
        params.is_ca = IsCa::NoCa;
        let key_pair = KeyPair::generate()
            .map_err(|e| SyncError::new("TLS_IDENTITY", format!("Не удалось создать ключ: {e}")))?;
        let cert = params
            .self_signed(&key_pair)
            .map_err(|e| SyncError::new("TLS_IDENTITY", format!("Не удалось подписать сертификат: {e}")))?;
        let cert_der = cert.der().to_vec();
        let key_der = key_pair.serialize_der();
        let pin = pin_of_der(&cert_der);
        Ok(ServerIdentity {
            server_id: server_id.to_string(),
            server_name: SERVER_NAME.to_string(),
            cert_der,
            pin,
            key_der,
        })
    }

    /// The file of the public identity in the storage of the application.
    pub fn store_path(app_data_dir: &Path) -> PathBuf {
        app_data_dir.join("server-identity.json")
    }

    /// Reads the identity of the computer or creates it once.
    ///
    /// The identity is stored, so the phone reconnects to the same confirmed
    /// identity after a restart or a change of the network: the address of the
    /// service is only the address of the transport.
    pub fn load_or_generate(app_data_dir: &Path) -> Result<Self, SyncError> {
        let store = default_store();
        Self::load_or_generate_with_store(app_data_dir, store.as_ref())
    }

    /// Reads the identity using the given store of secrets. The identity is
    /// never replaced silently: a broken file or an unavailable secret store
    /// is an explicit error.
    pub fn load_or_generate_with_store(
        app_data_dir: &Path,
        store: &dyn SecretStore,
    ) -> Result<Self, SyncError> {
        let path = Self::store_path(app_data_dir);
        let account = account_of(app_data_dir);
        let text = match std::fs::read_to_string(&path) {
            Ok(text) => text,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                let identity = Self::generate()?;
                identity.save_secret(app_data_dir, store)?;
                identity.save_public(app_data_dir)?;
                return Ok(identity);
            }
            Err(err) => {
                return Err(SyncError::new(
                    "TLS_IDENTITY",
                    format!("Не удалось прочитать файл идентичности: {err}"),
                ));
            }
        };
        let stored: StoredIdentity = serde_json::from_str(&text).map_err(|e| {
            SyncError::new(
                "TLS_IDENTITY",
                format!("Файл идентичности повреждён; доверие не изменено: {e}"),
            )
        })?;
        if stored.server_name.is_empty() || stored.cert_der.is_empty() || stored.pin.is_empty() {
            return Err(SyncError::new(
                "TLS_IDENTITY",
                "Файл идентичности неполный; доверие не изменено",
            ));
        }
        if pin_of_der(&stored.cert_der) != stored.pin {
            return Err(SyncError::new(
                "TLS_IDENTITY",
                "Привязка сертификата не совпадает с файлом идентичности; доверие не изменено",
            ));
        }
        if !stored.key_der.is_empty() {
            // Legacy file: move the key into the system storage and read it
            // back before the file loses the private part.
            let key = stored.key_der.clone();
            store.set(&account, &key)?;
            let readback = store.get(&account)?.ok_or_else(|| {
                SyncError::new(
                    "SECRET_STORE_UNAVAILABLE",
                    "Не удалось проверить ключ в системном хранилище; файл идентичности не изменён",
                )
            })?;
            if readback != key {
                return Err(SyncError::new(
                    "SECRET_STORE_UNAVAILABLE",
                    "Сохранённый ключ не совпадает с исходным; файл идентичности не изменён",
                ));
            }
            let server_id = stored
                .server_id
                .clone()
                .filter(|value| !value.trim().is_empty())
                .unwrap_or_else(new_server_id);
            let identity = ServerIdentity {
                server_id: server_id.clone(),
                server_name: stored.server_name.clone(),
                cert_der: stored.cert_der.clone(),
                pin: stored.pin.clone(),
                key_der: key,
            };
            // The key and the certificate must build a working server config
            // before the public file is rewritten.
            identity.server_config()?;
            identity.save_public(app_data_dir)?;
            return Ok(identity);
        }
        let server_id = stored
            .server_id
            .clone()
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| {
                SyncError::new(
                    "TLS_IDENTITY",
                    "В файле идентичности нет идентификатора сервера; доверие не изменено",
                )
            })?;
        let key = store.get(&account)?.ok_or_else(|| {
            SyncError::new(
                "SECRET_STORE_UNAVAILABLE",
                "Ключ сервера не найден в системном хранилище; идентичность не изменена",
            )
        })?;
        let identity = ServerIdentity {
            server_id,
            server_name: stored.server_name,
            cert_der: stored.cert_der,
            pin: stored.pin,
            key_der: key,
        };
        identity.server_config()?;
        Ok(identity)
    }

    /// Writes only the public part of the identity; the private key never
    /// reaches this file.
    fn save_public(&self, app_data_dir: &Path) -> Result<(), SyncError> {
        let path = Self::store_path(app_data_dir);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| {
                SyncError::new("TLS_IDENTITY", format!("Не удалось создать папку идентичности: {e}"))
            })?;
        }
        let stored = StoredIdentity {
            server_name: self.server_name.clone(),
            server_id: Some(self.server_id.clone()),
            cert_der: self.cert_der.clone(),
            key_der: Vec::new(),
            pin: self.pin.clone(),
        };
        let text = serde_json::to_string(&stored).map_err(|e| {
            SyncError::new("TLS_IDENTITY", format!("Не удалось сохранить сертификат: {e}"))
        })?;
        let temp = path.with_extension("tmp");
        std::fs::write(&temp, text).map_err(|e| {
            SyncError::new("TLS_IDENTITY", format!("Не удалось сохранить сертификат: {e}"))
        })?;
        std::fs::rename(&temp, &path).map_err(|e| {
            let _ = std::fs::remove_file(&temp);
            SyncError::new("TLS_IDENTITY", format!("Не удалось сохранить сертификат: {e}"))
        })
    }

    /// Writes the key to the system storage and verifies the read-back.
    fn save_secret(&self, app_data_dir: &Path, store: &dyn SecretStore) -> Result<(), SyncError> {
        let account = account_of(app_data_dir);
        store.set(&account, &self.key_der)?;
        match store.get(&account)? {
            Some(value) if value == self.key_der => Ok(()),
            Some(_) => Err(SyncError::new(
                "SECRET_STORE_UNAVAILABLE",
                "Ключ сервера записан с искажением; идентичность не сохранена",
            )),
            None => Err(SyncError::new(
                "SECRET_STORE_UNAVAILABLE",
                "Ключ сервера не найден после записи; идентичность не сохранена",
            )),
        }
    }

    pub fn server_config(&self) -> Result<Arc<ServerConfig>, SyncError> {
        let certs = vec![CertificateDer::from(self.cert_der.clone())];
        let key = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(self.key_der.clone()));
        let config = ServerConfig::builder_with_provider(crypto_provider())
            .with_safe_default_protocol_versions()
            .map_err(|e| SyncError::new("TLS_CONFIG", format!("Ошибка TLS: {e}")))?
            .with_no_client_auth()
            .with_single_cert(certs, key)
            .map_err(|e| SyncError::new("TLS_CONFIG", format!("Ошибка сертификата: {e}")))?;
        Ok(Arc::new(config))
    }
}

/// Verifies that the presented end-entity certificate exactly matches the pin from the QR
/// and that the certificate is presented for the expected stable server name.
#[derive(Debug)]
struct PinnedVerifier {
    expected_pin: String,
    expected_server_name: String,
    provider: Arc<CryptoProvider>,
}

impl ServerCertVerifier for PinnedVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, TlsError> {
        let name_ok = match server_name {
            ServerName::DnsName(dns) => dns.as_ref().eq_ignore_ascii_case(&self.expected_server_name),
            _ => false,
        };
        if !name_ok {
            return Err(TlsError::General("сертификат не соответствует имени сервера".into()));
        }
        let actual_pin = pin_of_der(end_entity.as_ref());
        if actual_pin != self.expected_pin {
            return Err(TlsError::General("неверная привязка сертификата".into()));
        }
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider.signature_verification_algorithms.supported_schemes()
    }
}

pub fn pinned_client_config(pin: &str, server_name: &str) -> Result<Arc<ClientConfig>, SyncError> {
    let provider = crypto_provider();
    let verifier = Arc::new(PinnedVerifier {
        expected_pin: pin.to_string(),
        expected_server_name: server_name.to_string(),
        provider: provider.clone(),
    });
    let config = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| SyncError::new("TLS_CONFIG", format!("Ошибка TLS: {e}")))?
        .dangerous()
        .with_custom_certificate_verifier(verifier)
        .with_no_client_auth();
    Ok(Arc::new(config))
}
