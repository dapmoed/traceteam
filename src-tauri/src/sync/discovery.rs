//! The announcement of the service in the local network (C6, T36).
//!
//! The desktop announces the service `_traceteam._tcp` in the local network.
//! The announcement has no name of the team, no tokens and no tasks: only the
//! type of the service, the name of the computer and the port. The address of
//! the service is only the address of the transport: the trusted identity is
//! the pinned certificate, not the address.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use mdns_sd::{ServiceDaemon, ServiceEvent, ServiceInfo};

/// The type of the service in the local network.
pub const SERVICE_TYPE: &str = "_traceteam._tcp.local.";

/// The service as it is seen in the local network.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscoveredService {
    pub instance: String,
    pub host: String,
    pub port: u16,
    /// The identifier of the server, if it announced it.
    pub server_id: Option<String>,
}

/// The announcement of the service of this computer.
pub fn announce(service_name: &str, host: &str, port: u16, server_id: &str) -> Result<ServiceDaemon, String> {
    let daemon = ServiceDaemon::new().map_err(|e| format!("Не удалось запустить объявление: {e}"))?;
    let mut properties: HashMap<String, String> = HashMap::new();
    // Only the identifier of the server: no name of the team and no secrets.
    properties.insert("serverId".to_string(), server_id.to_string());
    let info = ServiceInfo::new(SERVICE_TYPE, service_name, host, host, port, properties)
        .map_err(|e| format!("Не удалось подготовить объявление: {e}"))?
        .clone();
    daemon
        .register(info)
        .map_err(|e| format!("Не удалось объявить сервис: {e}"))?;
    Ok(daemon)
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
    Some(DiscoveredService {
        instance: info.fullname.clone(),
        host: info.host.trim_end_matches('.').to_string(),
        port,
        server_id,
    })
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
