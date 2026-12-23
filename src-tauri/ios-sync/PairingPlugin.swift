// Minimal iOS pairing adapter for TraceTeam (C6, T06).
//
// Device credentials are stored only on the device side (Keychain); React
// receives a DeviceSummary without tokens. TLS pinning and the HTTP client
// live in the native layer (rustls pairing module semantics implemented with
// URLSession + pinned certificate evaluation in the iOS target).
//
// This file is part of the iOS target integration; it is not compiled by the
// desktop `cargo test` build. Real-device verification is tracked as BLOCKED
// until a physical iPhone and signing identity are available.

import Foundation
import Security

enum KeychainStore {
    static let service = "com.example.traceteam.sync"

    static func saveToken(_ token: String, deviceId: String) throws {
        let data = Data(token.utf8)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: deviceId,
        ]
        SecItemDelete(query as CFDictionary)
        var attributes = query
        attributes[kSecValueData as String] = data
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(attributes as CFDictionary, nil)
        guard status == errSecSuccess else {
            throw NSError(domain: "TraceTeam", code: Int(status), userInfo: [NSLocalizedDescriptionKey: "Не удалось сохранить секрет устройства"])
        }
    }

    static func loadToken(deviceId: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: deviceId,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func deleteToken(deviceId: String) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: deviceId,
        ]
        SecItemDelete(query as CFDictionary)
    }
}

/// Required Info.plist entries for the iOS target (camera + local network):
/// - NSCameraUsageDescription: «Камера нужна для сканирования QR-кода компьютера.»
/// - NSLocalNetworkUsageDescription: «Локальная сеть нужна для получения данных с компьютера.»
/// - NSBonjourServices: ["_traceteam._tcp"]
///
/// Refusals in camera or local-network permissions keep the scan button active
/// so the user can grant access in Settings and retry.
