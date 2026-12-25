//! The announcement of the service in the local network (C6, T36, review #43).
//!
//! The desktop announces the service `_traceteam._tcp` in the local network.
//! The announcement has no name of the team, no tokens and no tasks: only the
//! type of the service, the name of the computer and the port. The address of
//! the service is only the address of the transport: the trusted identity is
//! the pinned certificate, not the address.
//!
//! The descriptor of the announcement is held until the service is stopped;
//! the status of the service reports the search as available only while the
//! announcement is active.

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use mdns_sd::{DaemonStatus, ServiceDaemon, ServiceEvent, ServiceInfo};

/// The type of the service in the local network.
pub const SERVICE_TYPE: &str = "_traceteam._tcp.local.";

/// How long to wait for the answer of the daemon about its sockets.
const DAEMON_STATUS_WAIT: Duration = Duration::from_millis(500);

/// The service as it is seen in the local network.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscoveredService {
    pub instance: String,
    pub host: String,
    pub port: u16,
    /// The identifier of the server, if it announced it.
    pub server_id: Option<String>,
}

/// The short label of the server for the names in the network.
fn short_id(server_id: &str) -> String {
    let compact: String = server_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect::<String>()
        .to_ascii_uppercase();
    let start = compact.len().saturating_sub(6);
    let short = &compact[start..];
    if short.is_empty() {
        "SERVER".to_string()
    } else {
        short.to_string()
    }
}

/// The names of the service in the network: the instance and the host name.
pub fn service_names(server_id: &str) -> (String, String) {
    let short = short_id(server_id);
    (format!("TraceTeam-{short}"), format!("traceteam-{}.local.", short.to_lowercase()))
}

/// The announcement of the service of this computer.
pub struct Announcement {
    daemon: ServiceDaemon,
    fullname: String,
}

impl Announcement {
    fn is_running(&self) -> bool {
        let Ok(receiver) = self.daemon.status() else {
            return false;
        };
        match receiver.recv_timeout(DAEMON_STATUS_WAIT) {
            Ok(DaemonStatus::Running(state)) => {
                state.ipv4_socket().is_bound() || state.ipv6_socket().is_bound()
            }
            _ => false,
        }
    }
}

impl Drop for Announcement {
    fn drop(&mut self) {
        let _ = self.daemon.unregister(&self.fullname);
        if let Ok(receiver) = self.daemon.shutdown() {
            let _ = receiver.recv_timeout(Duration::from_secs(1));
        }
    }
}

/// Announces the service on one concrete address and port. The returned
/// descriptor stops the announcement when it is dropped.
pub fn announce(
    service_name: &str,
    host: &str,
    port: u16,
    server_id: &str,
) -> Result<Announcement, String> {
    let address: IpAddr = host
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .parse()
        .map_err(|_| "Некорректный адрес для объявления сервиса".to_string())?;
    let hostname = format!("traceteam-{}.local.", short_id(server_id).to_lowercase());
    let daemon = ServiceDaemon::new().map_err(|e| format!("Не удалось запустить объявление: {e}"))?;
    let mut properties: HashMap<String, String> = HashMap::new();
    // Only the identifier of the server: no name of the team and no secrets.
    properties.insert("serverId".to_string(), server_id.to_string());
    let info = ServiceInfo::new(SERVICE_TYPE, service_name, hostname.as_str(), address, port, properties)
        .map_err(|e| format!("Не удалось подготовить объявление: {e}"))?;
    let fullname = info.get_fullname().to_string();
    if let Err(e) = daemon.register(info) {
        let _ = daemon.shutdown();
        return Err(format!("Не удалось объявить сервис: {e}"));
    }
    let announcement = Announcement { daemon, fullname };
    if !announcement.is_running() {
        return Err("Объявление сервиса недоступно: сокет локальной сети не открыт".to_string());
    }
    Ok(announcement)
}

/// The announcement of the service while it is running. The descriptor is
/// kept until the service is stopped or the address changes.
#[derive(Default)]
pub struct Announcer {
    current: Mutex<Option<Active>>,
}

struct Active {
    announcement: Announcement,
    host: String,
    port: u16,
    server_id: String,
}

impl Announcer {
    pub fn new() -> Self {
        Self::default()
    }

    /// Starts (or restarts) the announcement on the given address and port.
    /// A failed attempt leaves no active announcement, so the status honestly
    /// reports the search as unavailable.
    pub fn start(&self, server_id: &str, host: &str, port: u16) -> Result<(), String> {
        self.stop();
        let (instance, _) = service_names(server_id);
        let announcement = announce(&instance, host, port, server_id)?;
        let mut guard = self
            .current
            .lock()
            .map_err(|_| "Состояние объявления недоступно".to_string())?;
        *guard = Some(Active {
            announcement,
            host: host.to_string(),
            port,
            server_id: server_id.to_string(),
        });
        Ok(())
    }

    /// Stops the announcement and removes the service from the network.
    pub fn stop(&self) {
        let old = match self.current.lock() {
            Ok(mut guard) => guard.take(),
            Err(_) => None,
        };
        drop(old);
    }

    /// Whether the search of the computers in the network is available now.
    pub fn is_active(&self) -> bool {
        let guard = match self.current.lock() {
            Ok(guard) => guard,
            Err(_) => return false,
        };
        guard
            .as_ref()
            .map(|active| active.announcement.is_running())
            .unwrap_or(false)
    }

    /// The announced address and port, if the service is announced now.
    pub fn endpoint(&self) -> Option<(String, u16)> {
        let guard = self.current.lock().ok()?;
        guard.as_ref().map(|active| (active.host.clone(), active.port))
    }

    /// The server identifier that is announced now.
    pub fn server_id(&self) -> Option<String> {
        let guard = self.current.lock().ok()?;
        guard.as_ref().map(|active| active.server_id.clone())
    }
}

/// The search of the services of the type `_traceteam._tcp`.
///
/// The search is not available on every network: the caller shows the
/// repeated pairing instead of an empty list.
pub fn browse(timeout_ms: u64) -> Vec<DiscoveredService> {
    let daemon = match ServiceDaemon::new() {
        Ok(daemon) => daemon,
        Err(_) => return Vec::new(),
    };
    let receiver = match daemon.browse(SERVICE_TYPE) {
        Ok(receiver) => receiver,
        Err(_) => return Vec::new(),
    };
    let mut found: Vec<DiscoveredService> = Vec::new();
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    while Instant::now() < deadline {
        match receiver.recv_timeout(Duration::from_millis(200)) {
            Ok(ServiceEvent::ServiceResolved(info)) => {
                if let Some(service) = of_resolved(&info) {
                    if !found.iter().any(|item| item.instance == service.instance) {
                        found.push(service);
                    }
                }
            }
            Ok(_) => {}
            Err(_) => break,
        }
    }
    let _ = daemon.shutdown();
    found
}

/// The service as it is described by the answer of the network.
fn of_resolved(info: &mdns_sd::ResolvedService) -> Option<DiscoveredService> {
    let port = info.port;
    if port == 0 {
        return None;
    }
    let server_id = info
        .txt_properties
        .get_property_val_str("serverId")
        .map(|value| value.to_string())
        .filter(|value| !value.is_empty());
    // Prefer the IPv4 address from the answer: the phone connects to the
    // address of the transport, while the trust is the pinned certificate of
    // the computer (the host name is only the name of the announcement).
    let ipv4 = info
        .addresses
        .iter()
        .filter_map(|address| match address.to_ip_addr() {
            IpAddr::V4(value) => Some(value.to_string()),
            IpAddr::V6(_) => None,
        })
        .next();
    Some(DiscoveredService {
        instance: info.fullname.clone(),
        host: ipv4.unwrap_or_else(|| info.host.trim_end_matches('.').to_string()),
        port,
        server_id,
    })
}

/// Finds the announced service of the trusted computer by its server
/// identifier. The search stops as soon as the matching service is resolved
/// and returns `None` when the search is unavailable or the computer is not
/// found in time (R13).
pub fn find_service(server_id: &str, timeout_ms: u64) -> Option<DiscoveredService> {
    let daemon = ServiceDaemon::new().ok()?;
    let receiver = daemon.browse(SERVICE_TYPE).ok()?;
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let mut found = None;
    while Instant::now() < deadline {
        match receiver.recv_timeout(Duration::from_millis(100)) {
            Ok(ServiceEvent::ServiceResolved(info)) => {
                if let Some(service) = of_resolved(&info) {
                    if service.server_id.as_deref() == Some(server_id) {
                        found = Some(service);
                        break;
                    }
                }
            }
            Ok(_) => {}
            Err(_) => {
                // A timeout is normal while the answer of the network is on
                // the way: wait until the deadline, not only one interval.
            }
        }
    }
    let _ = daemon.shutdown();
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn t36_the_type_of_the_service_is_fixed() {
        assert_eq!(SERVICE_TYPE, "_traceteam._tcp.local.");
    }

    #[test]
    fn t36_the_search_of_an_empty_network_is_empty_and_not_an_error() {
        // The search may be unavailable: the caller shows the repeated pairing.
        let found = browse(50);
        assert!(found.is_empty());
    }
}
