// Native QR scanner of the TraceTeam iPhone app (T06, T37).
//
// WebKit on iOS has no working BarcodeDetector, so the camera is opened by
// AVFoundation. The scanner accepts only the pairing QR codes of the computer
// (`traceteam-pair-v1:`), keeps the manual input available on the pairing
// screen, reports an explicit error on camera refusal and lets the user cancel.

import AVFoundation
import Foundation
import Tauri
import UIKit

struct QrScanResponse: Encodable {
  let qr: String?
}

class QrScanPlugin: Plugin {
  private var activeScanner: QrScannerViewController?

  @objc public func scan(_ invoke: Invoke) {
    DispatchQueue.main.async {
      if self.activeScanner != nil {
        invoke.reject("Сканер уже открыт", code: "QR_SCANNER_BUSY")
        return
      }
      switch AVCaptureDevice.authorizationStatus(for: .video) {
      case .authorized:
        self.presentScanner(invoke)
      case .notDetermined:
        AVCaptureDevice.requestAccess(for: .video) { granted in
          DispatchQueue.main.async {
            if granted {
              self.presentScanner(invoke)
            } else {
              invoke.reject("Нет доступа к камере", code: "CAMERA_DENIED")
            }
          }
        }
      case .denied, .restricted:
        invoke.reject("Нет доступа к камере", code: "CAMERA_DENIED")
      @unknown default:
        invoke.reject("Камера недоступна", code: "CAMERA_UNAVAILABLE")
      }
    }
  }

  private func presentScanner(_ invoke: Invoke) {
    guard let presenter = invoke.presentingViewController() else {
      invoke.reject("Не удалось открыть сканер", code: "QR_SCANNER_UNAVAILABLE")
      return
    }
    let scanner = QrScannerViewController()
    scanner.modalPresentationStyle = .fullScreen
    scanner.onFinish = { [weak self, weak scanner] qr, message, code in
      scanner?.dismiss(animated: true) {
        self?.activeScanner = nil
        if let qr = qr {
          invoke.resolve(QrScanResponse(qr: qr))
        } else if let message = message {
          invoke.reject(message, code: code ?? "QR_NOT_FOUND")
        } else {
          // The user cancelled the scan: the pairing screen stays open.
          invoke.resolve(QrScanResponse(qr: nil))
        }
      }
    }
    self.activeScanner = scanner
    presenter.present(scanner, animated: true)
  }
}

@_cdecl("init_plugin_qr_scan")
public func initPlugin() -> Plugin {
  return QrScanPlugin()
}

/// The full-screen camera scanner: a preview, a hint, the cancel button and
/// a 15-second timeout. The session configuration and the metadata callback
/// work on the main thread, so the presentation and dismissal are ordered.
final class QrScannerViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
  var onFinish: ((String?, String?, String?) -> Void)?

  private let session = AVCaptureSession()
  private let sessionQueue = DispatchQueue(label: "com.example.traceteam.qr.session")
  private var previewLayer: AVCaptureVideoPreviewLayer?
  private let titleLabel = UILabel()
  private let hintLabel = UILabel()
  private let cancelButton = UIButton(type: .system)
  private var timeoutTimer: Timer?
  private var finished = false
  private var configured = false
  private var configurationError: (String, String)?

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .black

    let previewView = ScannerPreviewView()
    previewView.translatesAutoresizingMaskIntoConstraints = false
    previewView.previewLayer.videoGravity = .resizeAspectFill
    view.addSubview(previewView)
    previewView.previewLayer.session = session
    self.previewLayer = previewView.previewLayer

    titleLabel.text = "Сканирование QR"
    titleLabel.textColor = .white
    titleLabel.font = .boldSystemFont(ofSize: 22)
    titleLabel.textAlignment = .center
    titleLabel.numberOfLines = 0
    titleLabel.accessibilityIdentifier = "qr-scan-title"

    hintLabel.text = "Наведите камеру на QR-код на экране компьютера"
    hintLabel.textColor = .white
    hintLabel.font = .systemFont(ofSize: 16)
    hintLabel.textAlignment = .center
    hintLabel.numberOfLines = 0
    hintLabel.accessibilityIdentifier = "qr-scan-hint"

    cancelButton.setTitle("Отмена", for: .normal)
    cancelButton.setTitleColor(.white, for: .normal)
    cancelButton.titleLabel?.font = .boldSystemFont(ofSize: 17)
    cancelButton.backgroundColor = UIColor(white: 0.15, alpha: 0.85)
    cancelButton.layer.cornerRadius = 12
    cancelButton.accessibilityIdentifier = "qr-scan-cancel"
    cancelButton.addTarget(self, action: #selector(cancelTapped), for: .touchUpInside)

    let overlay = UIView()
    overlay.translatesAutoresizingMaskIntoConstraints = false
    overlay.backgroundColor = UIColor(white: 0, alpha: 0.45)
    overlay.layer.cornerRadius = 16
    overlay.addSubview(titleLabel)
    overlay.addSubview(hintLabel)
    titleLabel.translatesAutoresizingMaskIntoConstraints = false
    hintLabel.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(overlay)
    view.addSubview(cancelButton)
    cancelButton.translatesAutoresizingMaskIntoConstraints = false

    NSLayoutConstraint.activate([
      previewView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      previewView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      previewView.topAnchor.constraint(equalTo: view.topAnchor),
      previewView.bottomAnchor.constraint(equalTo: view.bottomAnchor),

      overlay.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 16),
      overlay.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -16),
      overlay.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 24),

      titleLabel.leadingAnchor.constraint(equalTo: overlay.leadingAnchor, constant: 16),
      titleLabel.trailingAnchor.constraint(equalTo: overlay.trailingAnchor, constant: -16),
      titleLabel.topAnchor.constraint(equalTo: overlay.topAnchor, constant: 16),
      hintLabel.leadingAnchor.constraint(equalTo: overlay.leadingAnchor, constant: 16),
      hintLabel.trailingAnchor.constraint(equalTo: overlay.trailingAnchor, constant: -16),
      hintLabel.topAnchor.constraint(equalTo: titleLabel.bottomAnchor, constant: 8),
      hintLabel.bottomAnchor.constraint(equalTo: overlay.bottomAnchor, constant: -16),

      cancelButton.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 24),
      cancelButton.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -24),
      cancelButton.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -24),
      cancelButton.heightAnchor.constraint(equalToConstant: 50),
    ])

    timeoutTimer = Timer.scheduledTimer(withTimeInterval: 15.0, repeats: false) { [weak self] _ in
      self?.finish(qr: nil, message: "QR-код не найден, попробуйте ещё раз", code: "QR_NOT_FOUND")
    }
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    startCameraIfNeeded()
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    updatePreviewOrientation()
  }

  @objc private func cancelTapped() {
    finish(qr: nil, message: nil, code: nil)
  }

  private func startCameraIfNeeded() {
    if configured {
      if let error = configurationError {
        finish(qr: nil, message: error.0, code: error.1)
      }
      return
    }
    configured = true
    sessionQueue.async { [weak self] in
      guard let self = self else { return }
      self.session.beginConfiguration()
      var failure: (String, String)?
      if let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back)
        ?? AVCaptureDevice.default(for: .video),
        let input = try? AVCaptureDeviceInput(device: device),
        self.session.canAddInput(input)
      {
        self.session.addInput(input)
        let output = AVCaptureMetadataOutput()
        if self.session.canAddOutput(output) {
          self.session.addOutput(output)
          output.setMetadataObjectsDelegate(self, queue: .main)
          if output.availableMetadataObjectTypes.contains(.qr) {
            output.metadataObjectTypes = [.qr]
          } else {
            failure = ("Камера недоступна", "CAMERA_UNAVAILABLE")
          }
        } else {
          failure = ("Камера недоступна", "CAMERA_UNAVAILABLE")
        }
      } else {
        failure = ("Камера недоступна", "CAMERA_UNAVAILABLE")
      }
      self.session.commitConfiguration()
      if failure == nil {
        self.session.startRunning()
      }
      DispatchQueue.main.async {
        if let failure = failure {
          self.configurationError = failure
          self.finish(qr: nil, message: failure.0, code: failure.1)
        }
      }
    }
  }

  private func updatePreviewOrientation() {
    guard let connection = previewLayer?.connection else { return }
    let orientation = view.window?.windowScene?.interfaceOrientation ?? .portrait
    if #available(iOS 17.0, *) {
      let angle: CGFloat
      switch orientation {
      case .portrait, .unknown:
        angle = 90
      case .landscapeLeft:
        angle = 180
      case .landscapeRight:
        angle = 0
      case .portraitUpsideDown:
        angle = 270
      @unknown default:
        angle = 90
      }
      if connection.isVideoRotationAngleSupported(angle) {
        connection.videoRotationAngle = angle
      }
    }
  }

  func metadataOutput(
    _ output: AVCaptureMetadataOutput,
    didOutput metadataObjects: [AVMetadataObject],
    from connection: AVCaptureConnection
  ) {
    for object in metadataObjects {
      guard let code = object as? AVMetadataMachineReadableCodeObject,
        code.type == .qr,
        let value = code.stringValue
      else { continue }
      if value.hasPrefix("traceteam-pair-v1:") {
        finish(qr: value, message: nil, code: nil)
        return
      }
    }
  }

  private func finish(qr: String?, message: String?, code: String?) {
    if finished { return }
    finished = true
    timeoutTimer?.invalidate()
    timeoutTimer = nil
    sessionQueue.async { [session] in
      if session.isRunning {
        session.stopRunning()
      }
    }
    onFinish?(qr, message, code)
  }
}

/// The view whose layer is the camera preview, so Auto Layout sizes the layer.
final class ScannerPreviewView: UIView {
  override class var layerClass: AnyClass {
    AVCaptureVideoPreviewLayer.self
  }

  var previewLayer: AVCaptureVideoPreviewLayer {
    layer as! AVCaptureVideoPreviewLayer
  }
}
