//! Native QR scanner for the TraceTeam iPhone app (T06, T37).
//!
//! WebKit on iOS does not provide `BarcodeDetector`, so the camera is opened
//! by the native Swift plugin built on AVFoundation. Only the QR codes of the
//! computer (`traceteam-pair-v1:`) are accepted; cancelling the scanner returns
//! `None`, and refusal of the camera gives an explicit error for the retry.

use tauri::{plugin::TauriPlugin, Manager, Runtime};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_qr_scan);

/// The error of the native scanner: a code and a message for the interface.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QrScanError {
    pub code: String,
    pub message: String,
}

#[cfg(target_os = "ios")]
fn map_error(error: tauri::plugin::mobile::PluginInvokeError) -> QrScanError {
    match error {
        tauri::plugin::mobile::PluginInvokeError::InvokeRejected(response) => QrScanError {
            code: response.code.unwrap_or_else(|| "QR_SCAN_FAILED".to_string()),
            message: response
                .message
                .unwrap_or_else(|| "Не удалось выполнить сканирование".to_string()),
        },
        other => QrScanError { code: "QR_SCAN_FAILED".to_string(), message: other.to_string() },
    }
}

/// Builds the plugin: on iOS it registers the Swift scanner, on the desktop
/// the plugin is not registered so the crate still compiles everywhere.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("traceteam-qr-scan")
        .setup(|app, api| {
            #[cfg(target_os = "ios")]
            {
                let handle = api.register_ios_plugin(init_plugin_qr_scan)?;
                app.manage(handle);
            }
            #[cfg(not(target_os = "ios"))]
            {
                let _ = (app, api);
            }
            Ok(())
        })
        .build()
}

/// Opens the native camera scanner and returns the pairing QR code, or `None`
/// when the user cancelled the scan.
#[cfg(target_os = "ios")]
pub fn scan_qr<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<Option<String>, QrScanError> {
    #[derive(serde::Deserialize)]
    struct Response {
        #[serde(default)]
        qr: Option<String>,
    }
    let handle: &tauri::plugin::PluginHandle<R> = app.state::<tauri::plugin::PluginHandle<R>>().inner();
    let response: Response = handle
        .run_mobile_plugin("scan", serde_json::json!({}))
        .map_err(map_error)?;
    Ok(response.qr)
}
