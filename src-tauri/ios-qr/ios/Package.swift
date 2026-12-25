// swift-tools-version:5.3

import PackageDescription

let package = Package(
  name: "traceteam-qr-scan",
  platforms: [
    .macOS(.v10_13),
    .iOS(.v13),
  ],
  products: [
    .library(
      name: "traceteam-qr-scan",
      type: .static,
      targets: ["traceteam-qr-scan"])
  ],
  dependencies: [
    .package(name: "Tauri", path: "../.tauri/tauri-api")
  ],
  targets: [
    .target(
      name: "traceteam-qr-scan",
      dependencies: [
        .byName(name: "Tauri")
      ],
      path: "Sources")
  ]
)
