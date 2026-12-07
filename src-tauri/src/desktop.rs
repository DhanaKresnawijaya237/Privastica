use std::{sync::atomic::Ordering, time::Duration};

use serde::Serialize;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow,
    WebviewWindowBuilder, Window, WindowEvent,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};
use tauri_plugin_autostart::ManagerExt;

use crate::{
    AppState,
    contracts::{GpuMetrics, NetworkMetrics, TelemetryFrame},
    settings::{OverlayPosition, Settings, SettingsPatch},
};

const TRAY: &str = "privastica";
const OVERLAY: &str = "overlay";

pub(crate) fn install_tray(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "Show Privastica", true, None::<&str>)?;
    let overlay = MenuItem::with_id(app, "overlay", "Toggle Mini-Overlay", true, None::<&str>)?;
    let polling = MenuItem::with_id(app, "polling", "Pause Polling", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &overlay, &polling, &quit])?;
    let mut tray = TrayIconBuilder::with_id(TRAY)
        .menu(&menu)
        .tooltip("Privastica")
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                show_main(tray.app_handle());
            }
        })
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "show" => show_main(app),
            "overlay" => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let enabled = !app.state::<AppState>().settings.get().overlay_enabled;
                    if let Err(error) = apply_settings(&app, overlay_patch(enabled)).await {
                        let _ = app.emit_to("main", "settings-error", &error);
                        eprintln!("{error}");
                    }
                });
            }
            "polling" => {
                let paused = app.state::<AppState>().telemetry.toggle_paused();
                let _ = polling.set_text(if paused {
                    "Resume Polling"
                } else {
                    "Pause Polling"
                });
                let _ = app.emit_to("main", "polling-paused", paused);
                if paused && let Some(tray) = app.tray_by_id(TRAY) {
                    let _ = tray.set_tooltip(Some("Privastica · Polling paused"));
                }
            }
            "quit" => {
                app.state::<AppState>().exiting.store(true, Ordering::SeqCst);
                app.exit(0);
            }
            _ => {}
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

#[cfg(windows)]
pub(crate) fn trim_process_working_set() {
    use windows::Win32::System::{ProcessStatus::EmptyWorkingSet, Threading::GetCurrentProcess};
    unsafe {
        let _ = EmptyWorkingSet(GetCurrentProcess());
    }
}

#[cfg(not(windows))]
pub(crate) fn trim_process_working_set() {}

#[cfg(windows)]
fn webview_browser_args() -> String {
    const LEAN_ARGS: &str = "--single-process --disable-gpu --enable-low-end-device-mode --disable-webgl --disable-webgl2 --disable-3d-apis --disable-accelerated-2d-canvas --disable-software-rasterizer --disable-audio-output --mute-audio --disable-speech-api --disable-notifications --renderer-process-limit=1 --no-first-run --no-default-browser-check --disable-domain-reliability --disable-extensions --disable-background-networking --disable-component-update --disable-sync --disable-default-apps --disable-translate --disable-features=msEdgeSpellcheck,msEdgeSidebarV2,msEdgeCollections,Translate,OptimizationHints,MediaRouter,InterestFeedContentSuggestions,AutofillServerCommunication,BackForwardCache --js-flags=--max-old-space-size=32 --disk-cache-size=1 --media-cache-size=1";
    match std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS") {
        Ok(extra) if !extra.trim().is_empty() => format!("{LEAN_ARGS} {}", extra.trim()),
        _ => LEAN_ARGS.to_owned(),
    }
}

pub(crate) fn create_main(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window("main") {
        return Ok(existing);
    }
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
        .ok_or("The main window configuration is missing.")?;
    let builder = WebviewWindowBuilder::from_config(app, config)
        .map_err(|error| format!("Could not configure the main window: {error}"))?;
    #[cfg(windows)]
    let builder = builder.additional_browser_args(&webview_browser_args());
    let window = builder
        .build()
        .map_err(|error| format!("Could not create the main window: {error}"))?;
    app.state::<AppState>().telemetry.set_main_visible(true);
    let _ = window.show();
    let _ = window.set_focus();
    Ok(window)
}

#[cfg(windows)]
pub(crate) fn install_show_listener(app: &AppHandle) {
    use windows::{
        Win32::{
            Foundation::{CloseHandle, WAIT_OBJECT_0},
            System::Threading::{CreateEventW, INFINITE, WaitForSingleObject},
        },
        core::PCWSTR,
    };

    let app = app.clone();
    std::thread::spawn(move || {
        let name: Vec<u16> = format!("Local\\PrivasticaShowMain-{}", std::process::id())
            .encode_utf16()
            .chain([0])
            .collect();
        let Ok(handle) = (unsafe { CreateEventW(None, false, false, PCWSTR(name.as_ptr())) })
        else {
            return;
        };
        loop {
            let result = unsafe { WaitForSingleObject(handle, INFINITE) };
            if result != WAIT_OBJECT_0 {
                break;
            }
            if app
                .try_state::<AppState>()
                .is_none_or(|state| state.exiting.load(Ordering::SeqCst))
            {
                break;
            }
            show_main(&app);
        }
        unsafe {
            let _ = CloseHandle(handle);
        }
    });
}

#[cfg(not(windows))]
pub(crate) fn install_show_listener(_app: &AppHandle) {}

pub(crate) fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        set_main_visibility(&window, true);
        let _ = window.set_focus();
    } else {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let state = app.state::<AppState>();
            let _change = state.desktop_change.lock().await;
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                set_main_visibility(&window, true);
                let _ = window.set_focus();
                return;
            }
            if let Err(error) = create_main(&app) {
                eprintln!("{error}");
            }
        });
    }
}

fn sync_main_visibility(window: &WebviewWindow) {
    if let (Ok(visible), Ok(minimized)) = (window.is_visible(), window.is_minimized()) {
        set_main_visibility(window, visible && !minimized);
    }
}

fn set_main_visibility(window: &WebviewWindow, visible: bool) {
    let telemetry = &window.state::<AppState>().telemetry;
    if !telemetry.set_main_visible(visible) {
        return;
    }

    #[cfg(windows)]
    {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL, ICoreWebView2_3, ICoreWebView2_19,
        };
        use windows_core::Interface;

        let _ = window.with_webview(move |webview| unsafe {
            let controller = webview.controller();
            if !visible {
                let _ = controller.SetIsVisible(false);
            }
            if let Ok(core) = controller.CoreWebView2() {
                if let Ok(core19) = core.cast::<ICoreWebView2_19>() {
                    let level = if visible {
                        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
                    } else {
                        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
                    };
                    let _ = core19.SetMemoryUsageTargetLevel(level);
                }
                if let Ok(core3) = core.cast::<ICoreWebView2_3>() {
                    if visible {
                        let _ = core3.Resume();
                    } else {
                        let _ = core3.TrySuspend(None);
                    }
                }
            }
            if visible {
                let _ = controller.SetIsVisible(true);
            } else {
                trim_process_working_set();
            }
        });
    }
}

pub(crate) fn on_window_event(window: &Window, event: &WindowEvent) {
    let app = window.app_handle();
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    match (window.label(), event) {
        ("main", WindowEvent::CloseRequested { api, .. }) => {
            api.prevent_close();
            if state.settings.get().minimize_to_tray_on_close {
                state.telemetry.stop_stream("main");
                state.telemetry.set_main_visible(false);
                crate::schedule_storage_idle_eviction(app);
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    let _change = state.desktop_change.lock().await;
                    if let Some(webview) = app.get_webview_window("main") {
                        let _ = webview.destroy();
                        while app.get_webview_window("main").is_some() {
                            state.main_destroyed.notified().await;
                        }
                    }
                    trim_process_working_set();
                });
            } else {
                state.exiting.store(true, Ordering::SeqCst);
                app.exit(0);
            }
        }
        ("main", WindowEvent::Resized(_) | WindowEvent::Focused(_)) => {
            if let Some(webview) = app.get_webview_window("main") {
                sync_main_visibility(&webview);
            }
        }
        (OVERLAY, WindowEvent::CloseRequested { api, .. }) => {
            api.prevent_close();
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = apply_settings(&app, overlay_patch(false)).await {
                    eprintln!("{error}");
                }
            });
        }
        (OVERLAY, WindowEvent::Moved(position))
            if window.is_visible().unwrap_or(false)
                && state.settings.record_position(OverlayPosition {
                    x: position.x,
                    y: position.y,
                }) =>
        {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(450)).await;
                app.state::<AppState>().settings.flush_position();
            });
        }
        _ => {}
    }
}

fn overlay_patch(enabled: bool) -> SettingsPatch {
    let mut patch = SettingsPatch::default();
    patch.overlay_enabled = Some(enabled);
    patch
}

pub(crate) async fn apply_settings(
    app: &AppHandle,
    patch: SettingsPatch,
) -> Result<Settings, String> {
    let state = app.state::<AppState>();
    let _change = state.desktop_change.lock().await;
    let previous = state.settings.get();
    let opening = patch.overlay_enabled == Some(true) && app.get_webview_window(OVERLAY).is_none();
    if opening {
        show_overlay(app, previous.overlay_position)?;
    }
    let autostart = app.autolaunch();
    let settings = state.settings.update(patch, |enabled| {
        (if enabled {
            autostart.enable()
        } else {
            autostart.disable()
        })
        .map_err(|error| format!("Could not change launch on startup: {error}"))
    });
    let settings = match settings {
        Ok(settings) => settings,
        Err(error) => {
            if opening {
                let _ = destroy_overlay(app).await;
            }
            return Err(error);
        }
    };
    state.telemetry.update_settings(&previous, &settings);
    if !settings.overlay_enabled {
        destroy_overlay(app).await?;
    }
    if previous.overlay_enabled != settings.overlay_enabled {
        let _ = app.emit_to("main", "overlay-visibility", settings.overlay_enabled);
    }
    if previous.overlay_opacity != settings.overlay_opacity {
        let _ = app.emit_to(OVERLAY, "overlay-opacity", settings.overlay_opacity);
    }
    Ok(settings)
}

async fn destroy_overlay(app: &AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(OVERLAY) {
        let state = app.state::<AppState>();
        window.destroy().map_err(|error| error.to_string())?;
        while app.get_webview_window(OVERLAY).is_some() {
            state.overlay_destroyed.notified().await;
        }
    }
    Ok(())
}

pub(crate) fn restore_overlay(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let _change = state.desktop_change.lock().await;
        let settings = state.settings.get();
        if settings.overlay_enabled
            && app.get_webview_window(OVERLAY).is_none()
            && let Err(error) = show_overlay(&app, settings.overlay_position)
        {
            let _ = app.emit_to("main", "settings-error", &error);
            eprintln!("{error}");
        }
    });
}

fn show_overlay(app: &AppHandle, saved: Option<OverlayPosition>) -> Result<(), String> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == OVERLAY)
        .ok_or("The Mini-Overlay window configuration is missing.")?;
    let builder = WebviewWindowBuilder::from_config(app, config)
        .map_err(|error| format!("Could not configure the Mini-Overlay: {error}"))?;
    // Share the default WebView2 environment with the main window to avoid duplicating
    // browser/GPU/Network/Storage Chromium processes.
    #[cfg(windows)]
    let builder = builder.additional_browser_args(&webview_browser_args());
    let window = builder
        .build()
        .map_err(|error| format!("Could not create the Mini-Overlay: {error}"))?;
    let position_and_show = (|| -> tauri::Result<()> {
        let monitors = window.available_monitors()?;
        let monitor = if let Some(saved) = saved {
            monitors
                .iter()
                .min_by_key(|monitor| {
                    let area = monitor.work_area();
                    let distance = |point: i32, start: i32, length: u32| {
                        let point = i128::from(point);
                        let start = i128::from(start);
                        let end = start + i128::from(length);
                        (point - point.clamp(start, end)).pow(2)
                    };
                    distance(saved.x, area.position.x, area.size.width)
                        + distance(saved.y, area.position.y, area.size.height)
                })
                .cloned()
        } else {
            window
                .primary_monitor()?
                .or_else(|| monitors.first().cloned())
        };
        if let Some(monitor) = monitor {
            let area = monitor.work_area();
            let size: PhysicalSize<u32> = tauri::LogicalSize::new(config.width, config.height)
                .to_physical(monitor.scale_factor());
            let width = size.width.min(area.size.width);
            let height = size.height.min(area.size.height);
            let right = area.position.x + (area.size.width - width) as i32;
            let bottom = area.position.y + (area.size.height - height) as i32;
            let x = saved
                .map_or(right - 16, |point| point.x)
                .clamp(area.position.x, right);
            let y = saved
                .map_or(area.position.y + 16, |point| point.y)
                .clamp(area.position.y, bottom);
            window.set_position(PhysicalPosition::new(x, y))?;
            if width != size.width || height != size.height {
                window.set_size(PhysicalSize::new(width, height))?;
            }
        }
        window.show()
    })();
    if let Err(error) = position_and_show {
        let _ = window.destroy();
        return Err(format!("Could not show the Mini-Overlay: {error}"));
    }
    app.state::<AppState>().telemetry.set_overlay_visible(true);
    Ok(())
}

fn preferred_gpu_id(app: &AppHandle) -> Option<String> {
    app.try_state::<AppState>()
        .and_then(|state| state.settings.get().selected_gpu_id)
}

fn active_gpu<'a>(
    frame: &'a TelemetryFrame,
    preferred_id: Option<&str>,
) -> Option<&'a GpuMetrics> {
    if let Some(gpu) = preferred_id.and_then(|id| frame.gpus.iter().find(|gpu| gpu.id == id)) {
        return Some(gpu);
    }
    let priority = |gpu: &GpuMetrics| {
        let preferred_vendor =
            gpu.id.starts_with("/gpu-nvidia/") || gpu.id.starts_with("/gpu-amd/");
        (preferred_vendor, gpu.vram_total_mb)
    };
    frame.gpus.iter().max_by(|left, right| {
        priority(left)
            .cmp(&priority(right))
            .then_with(|| left.usage_pct.total_cmp(&right.usage_pct))
    })
}

fn active_adapter(adapters: &[NetworkMetrics]) -> Option<&NetworkMetrics> {
    adapters
        .iter()
        .filter(|adapter| adapter.is_up)
        .max_by_key(|adapter| {
            (
                adapter_priority(&adapter.interface_name),
                adapter
                    .rx_bytes_per_sec
                    .saturating_add(adapter.tx_bytes_per_sec),
                adapter.link_speed_mbps,
            )
        })
}

#[cfg(windows)]
fn adapter_priority(name: &str) -> u8 {
    use windows::{
        Win32::{
            Foundation::ERROR_SUCCESS,
            NetworkManagement::IpHelper::{
                ConvertInterfaceAliasToLuid, GetIfEntry2, IF_TYPE_IEEE80211, MIB_IF_ROW2,
            },
        },
        core::PCWSTR,
    };

    let alias: Vec<_> = name.encode_utf16().chain([0]).collect();
    let mut row = MIB_IF_ROW2::default();
    if unsafe { ConvertInterfaceAliasToLuid(PCWSTR(alias.as_ptr()), &mut row.InterfaceLuid) }
        != ERROR_SUCCESS
        || unsafe { GetIfEntry2(&mut row) } != ERROR_SUCCESS
    {
        return 0;
    }

    // HardwareInterface is the first bit in MIB_IF_ROW2's status flags.
    let physical = row.InterfaceAndOperStatusFlags._bitfield & 1 != 0;
    match (physical, row.Type == IF_TYPE_IEEE80211) {
        (true, true) => 2,
        (true, false) => 1,
        _ => 0,
    }
}

#[cfg(not(windows))]
fn adapter_priority(_: &str) -> u8 {
    0
}

fn ram_pct(frame: &TelemetryFrame) -> f64 {
    let memory = &frame.memory;
    if memory.total_mb > 0 {
        (100.0 * memory.used_mb as f64 / memory.total_mb as f64).clamp(0.0, 100.0)
    } else {
        0.0
    }
}

pub(crate) fn publish_tooltip(app: &AppHandle, frame: &TelemetryFrame) {
    if let Some(tray) = app.tray_by_id(TRAY) {
        let summary = |usage: f64, temp: Option<f64>| match temp {
            Some(temp) => format!("{usage:.0}% ({temp:.0}°C)"),
            None => format!("{usage:.0}%"),
        };
        let preferred = preferred_gpu_id(app);
        let cpu = summary(frame.cpu.total_usage_pct, frame.cpu.package_temp_c);
        let gpu = active_gpu(frame, preferred.as_deref())
            .map_or_else(|| "—".to_string(), |gpu| summary(gpu.usage_pct, gpu.temp_c));
        let _ = tray.set_tooltip(Some(format!(
            "Privastica — CPU {cpu} | GPU {gpu} | RAM {:.0}%",
            ram_pct(frame)
        )));
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OverlayTelemetry {
    cpu_pct: f64,
    cpu_temp: Option<f64>,
    gpu_pct: Option<f64>,
    gpu_temp: Option<f64>,
    gpu_name: Option<String>,
    ram_pct: f64,
    ram_used_mb: u64,
    ram_total_mb: u64,
    rx_mbps: f64,
    tx_mbps: f64,
    rx_bytes_per_sec: u64,
    tx_bytes_per_sec: u64,
    fps: Option<f64>,
}

pub(crate) fn publish_overlay(app: &AppHandle, frame: &TelemetryFrame) {
    let preferred = preferred_gpu_id(app);
    let gpu = active_gpu(frame, preferred.as_deref());
    let (rx, tx) = active_adapter(&frame.network).map_or((0, 0), |adapter| {
        (adapter.rx_bytes_per_sec, adapter.tx_bytes_per_sec)
    });
    let _ = app.emit_to(
        OVERLAY,
        "overlay-telemetry",
        OverlayTelemetry {
            cpu_pct: frame.cpu.total_usage_pct,
            cpu_temp: frame.cpu.package_temp_c,
            gpu_pct: gpu.map(|gpu| gpu.usage_pct),
            gpu_temp: gpu.and_then(|gpu| gpu.temp_c),
            gpu_name: gpu.map(|gpu| gpu.name.clone()),
            ram_pct: ram_pct(frame),
            ram_used_mb: frame.memory.used_mb,
            ram_total_mb: frame.memory.total_mb,
            rx_mbps: rx as f64 * 8.0 / 1e6,
            tx_mbps: tx as f64 * 8.0 / 1e6,
            rx_bytes_per_sec: rx,
            tx_bytes_per_sec: tx,
            fps: frame.fps.current_fps,
        },
    );
}
