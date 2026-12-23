# iOS sync adapter (T06)

Минимальный нативный адаптер сопряжения для iPhone.

- `PairingPlugin.swift` — хранение удостоверения устройства в Keychain (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`), без передачи токена в React.
- Разрешения iOS (Info.plist приложения):
  - `NSCameraUsageDescription` — сканирование QR-кода компьютера.
  - `NSLocalNetworkUsageDescription` — загрузка данных по локальной сети.
  - `NSBonjourServices` = `["_traceteam._tcp"]` — локальное обнаружение сервера.
- При отказе в доступе к камере или локальной сети кнопка сканирования остаётся доступной для повтора после изменения разрешений.

Статус проверки: нативная сборка и проверка на физическом iPhone (авиарежим, отказ разрешений, видимость TT-127) — **BLOCKED**: в среде нет физического устройства и подписи. Требуется собственный bundle ID вместо `com.example.traceteam`, профиль подписи Xcode и устройство на том же роутере.
