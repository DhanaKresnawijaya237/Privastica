pub mod contracts;
mod desktop;
mod settings;
pub mod storage;
pub mod telemetry;

use std::sync::{
    Arc,
    atomic::{AtomicBool, AtomicU64, Ordering},
};
use std::time::Duration;

use contracts::{
    BloatSummary, CachedDriveSummary, StaticSystemInfo, StorageFilterPreset, StorageGroupBy,
    StorageScanEvent, StorageSearchResponse, StorageSubtreeResponse, TelemetryFrame,
};
use settings::{Settings, SettingsPatch, SettingsStore};
use storage::Storage;
use tauri::{
    AppHandle, Emitter, Manager, RunEvent, State, WebviewWindow, ipc::Channel,
    webview::PageLoadEvent,
};
use tauri_plugin_autostart::ManagerExt;
use telemetry::{LhmSnapshotStore, PresentMonSnapshotStore, Telemetry};

#[cfg(windows)]
use telemetry::{lhm_bridge, presentmon_bridge};

const STORAGE_IDLE_EVICT_SECS: u64 = 120;

struct AppState {
    telemetry: Telemetry,
    storage: Arc<Storage>,
    settings: SettingsStore,
    desktop_change: tokio::sync::Mutex<()>,
    main_destroyed: tokio::sync::Notify,
    overlay_destroyed: tokio::sync::Notify,
    exiting: AtomicBool,
    storage_evict_gen: AtomicU64,
    #[cfg(windows)]
    job: Arc<lhm_bridge::KillOnCloseJob>,
    #[cfg(windows)]
    presentmon: Option<presentmon_bridge::PresentMonCapture>,
}

pub(crate) fn schedule_storage_idle_eviction(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let generation = state.storage_evict_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(STORAGE_IDLE_EVICT_SECS)).await;
        let Some(state) = app.try_state::<AppState>() else {
            return;
        };
        if state.storage_evict_gen.load(Ordering::SeqCst) != generation {
            return;
        }
        if !state.storage.has_active_scan() && state.storage.evict_all_idle() > 0 {
            desktop::trim_process_working_set();
        }
    });
}

impl AppState {
    fn shutdown(&self) {
        self.telemetry.stop();
        self.settings.flush_position();
        self.storage.cancel_all();
        #[cfg(windows)]
        {
            if let Some(capture) = &self.presentmon {
                capture.stop();
            }
            self.job.terminate();
        }
    }
}

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> Settings {
    state.settings.get()
}

#[tauri::command]
async fn update_settings(app: AppHandle, patch: SettingsPatch) -> Result<Settings, String> {
    desktop::apply_settings(&app, patch).await
}

#[tauri::command]
async fn get_static_system_info(state: State<'_, AppState>) -> Result<StaticSystemInfo, String> {
    state.telemetry.static_system_info().await
}

#[tauri::command]
fn start_telemetry_stream(
    state: State<'_, AppState>,
    webview: WebviewWindow,
    interval_ms: u64,
    on_event: Channel<TelemetryFrame>,
) -> Result<(), String> {
    let _ = webview.emit("polling-paused", state.telemetry.is_paused());
    state.telemetry.start_stream(interval_ms, webview, on_event);
    Ok(())
}

#[tauri::command]
fn set_telemetry_interval(state: State<'_, AppState>, interval_ms: u64) -> Result<(), String> {
    state.telemetry.set_interval(interval_ms);
    Ok(())
}

#[tauri::command]
fn set_active_view(app: AppHandle, state: State<'_, AppState>, route: String) {
    let is_storage = route == "storage";
    state.telemetry.set_active_view(route);
    if is_storage {
        state.storage_evict_gen.fetch_add(1, Ordering::SeqCst);
    } else {
        schedule_storage_idle_eviction(&app);
    }
}

#[tauri::command]
fn set_sensors_requested(state: State<'_, AppState>, requested: bool) {
    state.telemetry.set_sensors_requested(requested);
}

#[tauri::command]
fn reset_sensor_minmax(state: State<'_, AppState>) -> Result<(), String> {
    state.telemetry.reset_sensor_minmax();
    Ok(())
}

#[tauri::command]
async fn scan_drive(
    state: State<'_, AppState>,
    drive: String,
    force_full: Option<bool>,
    on_event: Channel<StorageScanEvent>,
) -> Result<(), String> {
    state.storage.scan_drive_with_options(
        &drive,
        force_full.unwrap_or(false),
        move |event| on_event.send(event).is_ok(),
    )
}

#[tauri::command]
fn cancel_scan(state: State<'_, AppState>, drive: String) -> Result<(), String> {
    state.storage.cancel_scan(&drive)
}

#[tauri::command]
fn evict_drive_index(state: State<'_, AppState>, drive: String) -> Result<(), String> {
    state.storage.evict_drive_index(&drive)
}

#[tauri::command]
async fn list_cached_drives(state: State<'_, AppState>) -> Result<Vec<CachedDriveSummary>, String> {
    let storage = state.storage.clone();
    tokio::task::spawn_blocking(move || storage.list_cached_drives())
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn load_cached_drive(
    state: State<'_, AppState>,
    drive: String,
) -> Result<CachedDriveSummary, String> {
    let storage = state.storage.clone();
    tokio::task::spawn_blocking(move || storage.load_cached_drive(&drive))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn rescan_folder(
    state: State<'_, AppState>,
    drive: String,
    node_id: u32,
) -> Result<StorageSubtreeResponse, String> {
    let storage = state.storage.clone();
    tokio::task::spawn_blocking(move || storage.rescan_folder(&drive, node_id))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn get_storage_subtree(
    state: State<'_, AppState>,
    drive: String,
    node_id: u32,
    max_depth: u8,
    min_ratio: f64,
    max_nodes: Option<usize>,
    group_by: Option<StorageGroupBy>,
    filter_preset: Option<StorageFilterPreset>,
) -> Result<StorageSubtreeResponse, String> {
    let storage = state.storage.clone();
    tokio::task::spawn_blocking(move || {
        storage.get_storage_subtree_with_options(
            &drive,
            node_id,
            Some(max_depth),
            Some(min_ratio),
            max_nodes,
            group_by,
            filter_preset,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn get_bloat_summary(
    state: State<'_, AppState>,
    drive: String,
) -> Result<BloatSummary, String> {
    let storage = state.storage.clone();
    tokio::task::spawn_blocking(move || storage.get_bloat_summary(&drive))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn search_storage(
    state: State<'_, AppState>,
    drive: String,
    root_id: u32,
    query: String,
    limit: Option<usize>,
) -> Result<StorageSearchResponse, String> {
    let storage = state.storage.clone();
    let max_hits = limit.unwrap_or(50);
    tokio::task::spawn_blocking(move || storage.search_storage(&drive, root_id, &query, max_hits))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn reveal_in_explorer(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let storage = state.storage.clone();
    tokio::task::spawn_blocking(move || storage::reveal_in_explorer(&storage, &path))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn move_to_recycle_bin(
    state: State<'_, AppState>,
    drive: String,
    node_id: u32,
) -> Result<StorageSubtreeResponse, String> {
    let storage = state.storage.clone();
    tokio::task::spawn_blocking(move || storage::move_to_recycle_bin(&storage, &drive, node_id))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn move_many_to_recycle_bin(
    state: State<'_, AppState>,
    drive: String,
    node_ids: Vec<u32>,
) -> Result<StorageSubtreeResponse, String> {
    let storage = state.storage.clone();
    tokio::task::spawn_blocking(move || {
        storage::move_many_to_recycle_bin(&storage, &drive, &node_ids)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(windows)]
#[tauri::command]
fn relaunch_as_admin(app: AppHandle) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::{
        Win32::{
            Foundation::{ERROR_CANCELLED, GetLastError, SetLastError, WIN32_ERROR},
            UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
        },
        core::{PCWSTR, w},
    };

    if telemetry::capabilities::is_elevated() {
        return Ok(());
    }
    let executable = std::env::current_exe().map_err(|error| error.to_string())?;
    let executable: Vec<_> = executable.as_os_str().encode_wide().chain([0]).collect();
    // Clear the thread's previous error so a cancelled prompt can be identified reliably.
    let (result, error) = unsafe {
        SetLastError(WIN32_ERROR(0));
        let result = ShellExecuteW(
            None,
            w!("runas"),
            PCWSTR(executable.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        );
        (result.0 as isize, GetLastError())
    };
    if result > 32 {
        app.state::<AppState>().exiting.store(true, Ordering::SeqCst);
        app.exit(0);
        Ok(())
    } else if error == ERROR_CANCELLED {
        Ok(())
    } else {
        Err(format!(
            "Could not relaunch as Administrator (shell code {result}, Windows error {}).",
            error.0
        ))
    }
}

#[cfg(not(windows))]
#[tauri::command]
fn relaunch_as_admin(_app: AppHandle) -> Result<(), String> {
    Err("Administrator relaunch is available on Windows.".into())
}

#[cfg(windows)]
fn maybe_auto_elevate(settings: &Settings) {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::{
        Win32::{
            Foundation::{ERROR_CANCELLED, GetLastError, SetLastError, WIN32_ERROR},
            UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
        },
        core::{PCWSTR, w},
    };

    if !settings.auto_elevate
        || telemetry::capabilities::is_elevated()
        || std::env::args_os().any(|arg| arg == "--no-auto-elevate")
        || std::env::var_os("PRIVASTICA_NO_AUTO_ELEVATE").as_deref() == Some(OsStr::new("1"))
    {
        return;
    }

    let Ok(executable) = std::env::current_exe() else {
        return;
    };
    let executable: Vec<u16> = executable.as_os_str().encode_wide().chain([0]).collect();
    let (result, error) = unsafe {
        SetLastError(WIN32_ERROR(0));
        let result = ShellExecuteW(
            None,
            w!("runas"),
            PCWSTR(executable.as_ptr()),
            w!("--no-auto-elevate"),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        );
        (result.0 as isize, GetLastError())
    };
    if result > 32 {
        std::process::exit(0);
    } else if error != ERROR_CANCELLED {
        eprintln!(
            "Auto-elevation did not launch (shell code {result}, Windows error {}); continuing in Standard mode.",
            error.0
        );
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .setup(|app| {
            let settings = SettingsStore::load(
                app.path().app_config_dir()?.join("settings.json"),
                app.autolaunch().is_enabled().ok(),
            );
            let initial = settings.get();
            #[cfg(windows)]
            maybe_auto_elevate(&initial);

            let lhm = LhmSnapshotStore::default();
            let presentmon = PresentMonSnapshotStore::default();
            let main_visible = true;
            #[cfg(windows)]
            let job = Arc::new(lhm_bridge::KillOnCloseJob::new()?);
            #[cfg(windows)]
            let bridge = lhm_bridge::start(
                app.handle().clone(),
                lhm.clone(),
                job.clone(),
                initial.polling_interval_ms,
                !main_visible,
            );
            let telemetry = Telemetry::new(
                lhm,
                #[cfg(windows)]
                bridge,
                presentmon.clone(),
                &initial,
                main_visible,
            );
            let storage_cache_dir = app.path().app_local_data_dir()?.join("storage-cache");
            app.manage(AppState {
                #[cfg(windows)]
                presentmon: presentmon_bridge::start(
                    app.handle().clone(),
                    presentmon,
                    job.clone(),
                    telemetry.clone(),
                ),
                telemetry,
                storage: Arc::new(Storage::with_cache_dir(storage_cache_dir)),
                settings,
                desktop_change: tokio::sync::Mutex::new(()),
                main_destroyed: tokio::sync::Notify::new(),
                overlay_destroyed: tokio::sync::Notify::new(),
                exiting: AtomicBool::new(false),
                storage_evict_gen: AtomicU64::new(0),
                #[cfg(windows)]
                job,
            });
            desktop::install_tray(app.handle())?;
            desktop::install_show_listener(app.handle());
            desktop::create_main(app.handle()).map_err(std::io::Error::other)?;
            app.state::<AppState>()
                .telemetry
                .start_background(app.handle().clone());
            desktop::restore_overlay(app.handle());
            Ok(())
        })
        .on_window_event(desktop::on_window_event)
        .on_page_load(|webview, payload| {
            if payload.event() == PageLoadEvent::Started
                && let Some(state) = webview.try_state::<AppState>()
            {
                state.telemetry.stop_stream(webview.label());
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            update_settings,
            get_static_system_info,
            start_telemetry_stream,
            set_telemetry_interval,
            set_active_view,
            set_sensors_requested,
            reset_sensor_minmax,
            scan_drive,
            cancel_scan,
            evict_drive_index,
            list_cached_drives,
            load_cached_drive,
            rescan_folder,
            get_storage_subtree,
            get_bloat_summary,
            search_storage,
            reveal_in_explorer,
            move_to_recycle_bin,
            move_many_to_recycle_bin,
            relaunch_as_admin,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Privastica")
        .run(|app, event| match event {
            RunEvent::ExitRequested { api, .. } => {
                if !app.state::<AppState>().exiting.load(Ordering::SeqCst) {
                    api.prevent_exit();
                }
            }
            RunEvent::Exit => app.state::<AppState>().shutdown(),
            RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Destroyed,
                ..
            } if label == "main" => {
                let state = app.state::<AppState>();
                state.telemetry.stop_stream("main");
                state.telemetry.set_main_visible(false);
                state.main_destroyed.notify_one();
                desktop::trim_process_working_set();
            }
            RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Destroyed,
                ..
            } if label == "overlay" => {
                let state = app.state::<AppState>();
                state.telemetry.set_overlay_visible(false);
                state.overlay_destroyed.notify_one();
                desktop::trim_process_working_set();
            }
            _ => {}
        });
}
