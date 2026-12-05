pub mod contracts;

use contracts::{StaticSystemInfo, StorageScanEvent, StorageSubtreeResponse, TelemetryFrame};
use tauri::ipc::Channel;

fn pending<T>() -> Result<T, String> {
    Err("Live backend is unavailable in Phase 0. Start with VITE_USE_MOCK=true.".into())
}

#[tauri::command]
fn get_static_system_info() -> Result<StaticSystemInfo, String> {
    pending()
}

#[tauri::command]
fn start_telemetry_stream(
    interval_ms: u64,
    on_event: Channel<TelemetryFrame>,
) -> Result<(), String> {
    let _ = (interval_ms, on_event);
    pending()
}

#[tauri::command]
fn set_telemetry_interval(interval_ms: u64) -> Result<(), String> {
    let _ = interval_ms;
    pending()
}

#[tauri::command]
fn reset_sensor_minmax() -> Result<(), String> {
    pending()
}

#[tauri::command]
fn scan_drive(drive: String, on_event: Channel<StorageScanEvent>) -> Result<(), String> {
    let _ = (drive, on_event);
    pending()
}

#[tauri::command]
fn cancel_scan(drive: String) -> Result<(), String> {
    let _ = drive;
    pending()
}

#[tauri::command]
fn get_storage_subtree(
    drive: String,
    node_id: u32,
    max_depth: u8,
    min_ratio: f64,
) -> Result<StorageSubtreeResponse, String> {
    let _ = (drive, node_id, max_depth, min_ratio);
    pending()
}

#[tauri::command]
fn reveal_in_explorer(path: String) -> Result<(), String> {
    let _ = path;
    pending()
}

#[tauri::command]
fn move_to_recycle_bin(drive: String, node_id: u32) -> Result<StorageSubtreeResponse, String> {
    let _ = (drive, node_id);
    pending()
}

#[tauri::command]
fn relaunch_as_admin() -> Result<(), String> {
    pending()
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            get_static_system_info,
            start_telemetry_stream,
            set_telemetry_interval,
            reset_sensor_minmax,
            scan_drive,
            cancel_scan,
            get_storage_subtree,
            reveal_in_explorer,
            move_to_recycle_bin,
            relaunch_as_admin,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Privastica");
}
