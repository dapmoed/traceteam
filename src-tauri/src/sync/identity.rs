//! Local TLS identity: self-signed certificate, pin and pinned client verifier (C6, T06/T36).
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

#[derive(Clone, Serialize, Deserialize)]
pub struct ServerIdentity {
    pub server_name: String,
    pub cert_der: Vec<u8>,
    pub key_der: Vec<u8>,
    pub pin: String,
}

impl std::fmt::Debug for ServerIdentity {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ServerIdentity")
            .field("server_name", &self.server_name)
            .field("pin", &self.pin)
            .finish()
    }
}

impl ServerIdentity {
    pub fn generate() -> Result<Self, SyncError> {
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
            server_name: SERVER_NAME.to_string(),
            cert_der,
            key_der,
            pin,
        })
    }

    /// The file of the identity in the storage of the application.
    pub fn store_path(app_data_dir: &Path) -> PathBuf {
        app_data_dir.join("server-identity.json")
    }

    /// Reads the identity of the computer or creates it once.
    ///
    /// The identity is stored, so the phone reconnects to the same confirmed
    /// identity after a restart or a change of the network: the address of the
    /// service is only the address of the transport.
    pub fn load_or_generate(app_data_dir: &Path) -> Result<Self, SyncError> {
        let path = Self::store_path(app_data_dir);
        if let Ok(text) = std::fs::read_to_string(&path) {
            if let Ok(identity) = serde_json::from_str::<ServerIdentity>(&text) {
                if !identity.cert_der.is_empty() && !identity.key_der.is_empty() {
                    return Ok(identity);
                }
            }
        }
        let identity = Self::generate()?;
        identity.save(app_data_dir)?;
        Ok(identity)
    }

    /// Writes the identity of the computer into the storage of the application.
    pub fn save(&self, app_data_dir: &Path) -> Result<(), SyncError> {
        let path = Self::store_path(app_data_dir);
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let text = serde_json::to_string(self)
            .map_err(|e| SyncError::new("TLS_IDENTITY", format!("Не удалось сохранить сертификат: {e}")))?;
        std::fs::write(&path, text)
            .map_err(|e| SyncError::new("TLS_IDENTITY", format!("Не удалось сохранить сертификат: {e}")))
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
