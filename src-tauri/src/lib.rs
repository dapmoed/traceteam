//! TraceTeam native core.
//!
//! Desktop builds register the workspace, export, backup and LAN server
//! commands; mobile (iOS) builds only expose the read-only phone copy, its
//! local configuration and pairing (C6, review #40).

pub mod commands;
#[cfg(desktop)]
pub mod db;
#[cfg(desktop)]
pub mod files;
pub mod sync;
pub mod util;

/// Desktop: the working database, the LAN service and the full command set.
#[cfg(desktop)]
fn run_desktop() {
    use commands::workspace::AppState;
    use std::sync::Mutex;
    use sync::commands::SyncAppState;

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            use tauri::Manager;
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let db_path = data_dir.join("traceteam.db");
            // An interrupted restore is completed or rolled back before the
            // working database is opened (R05).
            let recovery = db::recover_interrupted_restore(&db_path)
                .map_err(|error| std::io::Error::other(error.0))?;
            if let Some(message) = recovery.message {
                eprintln!("TraceTeam: {message}");
            }
            let mut conn = db::open_connection(&db_path)?;
            let clock = util::Clock::system();
            let options = db::migrate::MigrateOptions::new(&clock.today_local());
            db::migrate::migrate_connection(&mut conn, Some(&db_path), &options)
                .map_err(std::io::Error::other)?;
            app.manage(AppState {
                db: std::sync::Arc::new(Mutex::new(Some(conn))),
                db_path,
                clock,
                maintenance: std::sync::Arc::new(Mutex::new(())),
            });
            let sync_state = SyncAppState::default();
            *sync_state.app_data_dir.lock().unwrap() = Some(data_dir);
            app.manage(sync_state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::workspace::read_workspace,
            commands::workspace::apply_changes,
            sync::commands::start_pairing,
            sync::commands::sync_list_devices,
            sync::commands::sync_revoke_device,
            sync::commands::sync_stop,
            sync::commands::sync_status,
            sync::commands::sync_refresh,
            sync::commands::sync_discover,
            commands::links::open_jira_issue,
            commands::calendar::load_calendar_source,
            files::export::export_files,
            commands::maintenance::backup_status,
            commands::maintenance::run_backup,
            commands::maintenance::verify_backup,
            commands::maintenance::restore_backup,
            commands::maintenance::choose_backup_folder,
        ])
        .run(tauri::generate_context!())
        .expect("error while running TraceTeam");
}

/// Mobile (iOS): only the local read-only copy, the local settings and pairing.
/// No working database is opened, no command of a work mutation, export,
/// backup or LAN server is registered.
#[cfg(mobile)]
fn run_mobile() {
    use commands::phone::PhoneState;

    let builder = tauri::Builder::default().plugin(tauri_plugin_opener::init());
    #[cfg(target_os = "ios")]
    let builder = builder.plugin(traceteam_qr_scan::init());
    builder
        .setup(|app| {
            use tauri::Manager;
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let config_path = commands::phone::config_path(&data_dir);
            let config = commands::phone::load_config(&config_path);
            app.manage(PhoneState {
                copy_path: commands::phone::copy_path(&data_dir),
                config_path,
                config: std::sync::Arc::new(std::sync::Mutex::new(config)),
                refresh_gate: std::sync::Arc::new(std::sync::Mutex::new(())),
            });
            Ok(())
        })
        .invoke_handler(commands::phone::handler::<tauri::Wry>())
        .run(tauri::generate_context!())
        .expect("error while running TraceTeam");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(desktop)]
    run_desktop();
    #[cfg(mobile)]
    run_mobile();
}
