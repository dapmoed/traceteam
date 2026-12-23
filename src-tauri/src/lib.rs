//! TraceTeam native core.
//!
//! Desktop builds register workspace commands; iOS builds only expose
//! read-only, pairing and local configuration commands (C6).

pub mod commands;
pub mod db;
pub mod files;
pub mod sync;
pub mod util;

use commands::phone::PhoneState;
use commands::workspace::AppState;
use std::sync::Mutex;
use sync::commands::SyncAppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            use tauri::Manager;
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let db_path = data_dir.join("traceteam.db");
            let mut conn = db::open_connection(&db_path)?;
            let options = db::migrate::MigrateOptions::new(&util::today_iso());
            db::migrate::migrate_connection(&mut conn, Some(&db_path), &options)
                .map_err(std::io::Error::other)?;
            app.manage(AppState { db: std::sync::Arc::new(Mutex::new(Some(conn))), db_path });
            let phone_state = PhoneState {
                copy_path: commands::phone::copy_path(&data_dir),
                config_path: commands::phone::config_path(&data_dir),
                config: std::sync::Mutex::new(commands::phone::PhoneConfig::default()),
            };
            app.manage(phone_state);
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
            sync::commands::pair_device,
            commands::links::open_jira_issue,
            files::export::export_files,
            commands::maintenance::backup_status,
            commands::maintenance::run_backup,
            commands::maintenance::verify_backup,
            commands::maintenance::restore_backup,
            commands::maintenance::choose_backup_folder,
            commands::phone::phone_read_copy,
            commands::phone::phone_publish_copy,
            commands::phone::phone_clear_copy,
            commands::phone::phone_get_config,
            commands::phone::phone_set_config,
        ])
        .run(tauri::generate_context!())
        .expect("error while running TraceTeam");
}
