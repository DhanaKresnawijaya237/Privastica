pub mod capabilities;
mod display;
mod drivers;
pub mod lhm_bridge;
mod os_metrics;
pub mod presentmon_bridge;

#[cfg(windows)]
fn sidecar(
    app: &tauri::AppHandle,
    name: &str,
) -> Result<tauri_plugin_shell::process::Command, tauri_plugin_shell::Error> {
    use tauri_plugin_shell::ShellExt;

    #[cfg(dev)]
    {
        // Cargo 1.100's build layout can leave Tauri's dev copies in the build directory.
        let staged = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("binaries")
            .join(format!("{name}-{}.exe", env!("TAURI_ENV_TARGET_TRIPLE")));
        Ok(app.shell().command(staged))
    }
    #[cfg(not(dev))]
    app.shell().sidecar(name)
}

use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex, OnceLock, RwLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use tauri::{AppHandle, WebviewWindow, async_runtime, ipc::Channel};
use tokio::{sync::Notify, time::Instant};

use crate::{
    contracts::{
        Capabilities, DiskMetrics, DriveInfo, FpsMetrics, FpsStatus, SensorReading,
        StaticSystemInfo, TelemetryFrame,
    },
    settings::Settings,
};

use self::{
    lhm_bridge::{LhmSnapshot, SmartDrive},
    os_metrics::OsMetrics,
};

pub use lhm_bridge::LhmSnapshotStore;
pub use presentmon_bridge::PresentMonSnapshotStore;

const MIB: u64 = 1024 * 1024;
const TRAY_INTERVAL_MS: u64 = 3000;

#[derive(Clone)]
pub struct Telemetry {
    shared: Arc<Shared>,
}

struct Shared {
    lhm: LhmSnapshotStore,
    #[cfg(windows)]
    lhm_bridge: lhm_bridge::LhmBridge,
    present_mon: PresentMonSnapshotStore,
    inventory: OnceLock<StaticSystemInfo>,
    interval_ms: AtomicU64,
    stream: Mutex<Option<Arc<Subscription>>>,
    stream_changed: Notify,
    paused: AtomicBool,
    stopped: AtomicBool,
    main_visible: AtomicBool,
    overlay_visible: AtomicBool,
    active_route: RwLock<String>,
    sensors_requested: AtomicBool,
    pinned_sensor_ids: RwLock<Vec<String>>,
    always_track_fps: AtomicBool,
    #[cfg(windows)]
    fps_changed: Notify,
}

struct Subscription {
    webview: WebviewWindow,
    channel: Channel<TelemetryFrame>,
}

impl Telemetry {
    pub(crate) fn new(
        lhm: LhmSnapshotStore,
        #[cfg(windows)] lhm_bridge: lhm_bridge::LhmBridge,
        present_mon: PresentMonSnapshotStore,
        settings: &Settings,
        main_visible: bool,
    ) -> Self {
        Self {
            shared: Arc::new(Shared {
                lhm,
                #[cfg(windows)]
                lhm_bridge,
                present_mon,
                inventory: OnceLock::new(),
                interval_ms: AtomicU64::new(settings.polling_interval_ms),
                stream: Mutex::new(None),
                stream_changed: Notify::new(),
                paused: AtomicBool::new(false),
                stopped: AtomicBool::new(false),
                main_visible: AtomicBool::new(main_visible),
                overlay_visible: AtomicBool::new(false),
                active_route: RwLock::new(settings.last_active_route.as_str().to_owned()),
                sensors_requested: AtomicBool::new(false),
                pinned_sensor_ids: RwLock::new(settings.pinned_sensor_ids.clone()),
                always_track_fps: AtomicBool::new(settings.always_track_fps),
                #[cfg(windows)]
                fps_changed: Notify::new(),
            }),
        }
    }

    pub async fn static_system_info(&self) -> Result<StaticSystemInfo, String> {
        let shared = Arc::clone(&self.shared);
        tokio::task::spawn_blocking(move || {
            let mut info = shared.inventory.get_or_init(static_inventory).clone();
            let lhm_connected = shared
                .with_lhm(|lhm| {
                    for drive in &mut info.drives {
                        if let Some(smart) = smart_drive(lhm, &drive.id) {
                            drive.smart_health_pct = smart.health_pct;
                            drive.smart_status = smart.status.clone();
                        }
                    }
                })
                .is_some();
            info.capabilities = Capabilities {
                is_elevated: capabilities::is_elevated(),
                pawn_io_installed: capabilities::pawn_io_installed(),
                lhm_connected,
                present_mon_available: shared
                    .present_mon
                    .read()
                    .is_ok_and(|snapshot| snapshot.available),
                mft_scan_available: false,
            };
            info.capabilities.mft_scan_available = info.capabilities.is_elevated
                && info.drives.iter().any(|drive| {
                    !drive.mount_point.is_empty() && drive.file_system.eq_ignore_ascii_case("NTFS")
                });
            info
        })
        .await
        .map_err(|error| error.to_string())
    }

    pub fn start_stream(
        &self,
        interval_ms: u64,
        webview: WebviewWindow,
        channel: Channel<TelemetryFrame>,
    ) {
        let mut stream = self.shared.stream.lock().unwrap_or_else(|e| e.into_inner());
        self.set_interval(interval_ms);
        *stream = Some(Arc::new(Subscription { webview, channel }));
        self.shared.stream_changed.notify_one();
    }

    pub fn start_background(&self, app: AppHandle) {
        async_runtime::spawn(Arc::clone(&self.shared).broadcast(app));
    }

    pub fn is_paused(&self) -> bool {
        self.shared.paused.load(Ordering::Relaxed)
    }

    pub fn toggle_paused(&self) -> bool {
        let was_paused = self.shared.paused.fetch_xor(true, Ordering::Relaxed);
        #[cfg(windows)]
        self.shared.lhm_bridge.set_paused(!was_paused);
        self.visibility_or_view_changed();
        !was_paused
    }

    pub fn stop(&self) {
        self.shared.stopped.store(true, Ordering::Relaxed);
        self.shared.stream_changed.notify_one();
        #[cfg(windows)]
        self.shared.lhm_bridge.stop();
    }

    pub fn set_interval(&self, interval_ms: u64) {
        let interval_ms = clamp_interval(interval_ms);
        if self.shared.interval_ms.swap(interval_ms, Ordering::Relaxed) != interval_ms {
            #[cfg(windows)]
            self.shared.lhm_bridge.set_interval(interval_ms);
            self.shared.stream_changed.notify_one();
        }
    }

    pub fn set_main_visible(&self, visible: bool) -> bool {
        if self.shared.main_visible.swap(visible, Ordering::Relaxed) == visible {
            return false;
        }
        self.visibility_changed();
        true
    }

    pub fn set_overlay_visible(&self, visible: bool) {
        if self.shared.overlay_visible.swap(visible, Ordering::Relaxed) != visible {
            self.visibility_changed();
        }
    }

    fn visibility_changed(&self) {
        #[cfg(windows)]
        self.shared.lhm_bridge.set_tray_mode(|| {
            !self.shared.main_visible.load(Ordering::Relaxed)
                && !self.shared.overlay_visible.load(Ordering::Relaxed)
        });
        self.visibility_or_view_changed();
    }

    fn visibility_or_view_changed(&self) {
        self.shared.stream_changed.notify_one();
        #[cfg(windows)]
        self.shared.fps_changed.notify_one();
    }

    pub fn set_active_view(&self, route: String) {
        let changed = {
            let mut active = self.shared.active_route.write().unwrap();
            if *active != route {
                *active = route;
                true
            } else {
                false
            }
        };
        if changed {
            self.visibility_or_view_changed();
        }
    }

    pub fn set_sensors_requested(&self, requested: bool) {
        if self
            .shared
            .sensors_requested
            .swap(requested, Ordering::Relaxed)
            != requested
        {
            self.shared.stream_changed.notify_one();
        }
    }

    pub(crate) fn update_settings(&self, previous: &Settings, settings: &Settings) {
        if previous.polling_interval_ms != settings.polling_interval_ms {
            self.set_interval(settings.polling_interval_ms);
        }
        if previous.pinned_sensor_ids != settings.pinned_sensor_ids {
            self.shared
                .pinned_sensor_ids
                .write()
                .unwrap()
                .clone_from(&settings.pinned_sensor_ids);
            self.shared.stream_changed.notify_one();
        }
        if previous.always_track_fps != settings.always_track_fps {
            self.shared
                .always_track_fps
                .store(settings.always_track_fps, Ordering::Relaxed);
            self.visibility_or_view_changed();
        }
    }

    #[cfg(windows)]
    fn fps_demand(&self) -> Option<bool> {
        if self.is_paused() {
            return None;
        }
        let always = self.shared.always_track_fps.load(Ordering::Relaxed);
        (self.shared.overlay_visible.load(Ordering::Relaxed)
            || (self.shared.main_visible.load(Ordering::Relaxed)
                && (always
                    || matches!(
                        self.shared.active_route.read().unwrap().as_str(),
                        "overview" | "network-display"
                    ))))
        .then_some(always)
    }

    #[cfg(windows)]
    fn gpu_is_busy(&self) -> bool {
        self.shared
            .with_lhm(|lhm| lhm.gpus.iter().any(|gpu| gpu.usage_pct > 12.0))
            .unwrap_or(false)
    }

    // Call on PageLoadEvent::Started to also release subscriptions before a WebView reload.
    pub fn stop_stream(&self, webview_label: &str) {
        if webview_label == "main" {
            self.set_sensors_requested(false);
        }
        let mut stream = self.shared.stream.lock().unwrap_or_else(|e| e.into_inner());
        if stream
            .as_ref()
            .is_some_and(|subscription| subscription.webview.label() == webview_label)
        {
            *stream = None;
            self.shared.stream_changed.notify_one();
        }
    }

    pub fn reset_sensor_minmax(&self) {
        self.shared.lhm.reset_sensor_minmax();
    }
}

impl Shared {
    async fn broadcast(self: Arc<Self>, app: AppHandle) {
        let mut os = OsMetrics::new();
        let mut tooltip_at = Instant::now();
        let mut was_active = false;
        let mut last_main_frame = TelemetryFrame::default();
        let mut paused_subscription = None;
        loop {
            let changed = self.stream_changed.notified();
            if self.stopped.load(Ordering::Relaxed) {
                return;
            }
            let main = self.main_visible.load(Ordering::Relaxed);
            let overlay = self.overlay_visible.load(Ordering::Relaxed);
            let active = main || overlay;
            if was_active && !active {
                os.stop_active_sampling();
            }
            was_active = active;
            let subscription = if main {
                self.stream
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone()
            } else {
                None
            };
            if self.paused.load(Ordering::Relaxed) {
                if let Some(subscription) = subscription
                    && paused_subscription
                        .as_ref()
                        .is_none_or(|previous| !Arc::ptr_eq(previous, &subscription))
                {
                    let mut frame = last_main_frame.clone();
                    frame.fps = FpsMetrics::with_status(FpsStatus::Paused);
                    self.send_frame(&subscription, frame);
                    paused_subscription = Some(subscription);
                }
                changed.await;
                continue;
            }
            paused_subscription = None;
            let sampled_at = Instant::now();
            let frame = self.frame(&mut os, main, overlay);
            if sampled_at >= tooltip_at {
                crate::desktop::publish_tooltip(&app, &frame);
                tooltip_at = sampled_at + Duration::from_secs(2);
            }

            if overlay {
                crate::desktop::publish_overlay(&app, &frame);
            }
            if let Some(subscription) = subscription {
                self.send_frame(&subscription, frame.clone());
            }
            if main {
                last_main_frame = frame;
            }
            let interval = Duration::from_millis(if active {
                self.interval_ms.load(Ordering::Relaxed)
            } else {
                TRAY_INTERVAL_MS
            });
            tokio::select! {
                biased;
                _ = changed => {},
                _ = tokio::time::sleep_until(sampled_at + interval) => {}
            }
        }
    }

    fn send_frame(&self, subscription: &Arc<Subscription>, frame: TelemetryFrame) {
        if subscription.channel.send(frame).is_err() {
            let mut stream = self.stream.lock().unwrap_or_else(|e| e.into_inner());
            if stream
                .as_ref()
                .is_some_and(|current| Arc::ptr_eq(current, subscription))
            {
                *stream = None;
            }
        }
    }

    fn with_lhm<T>(&self, read: impl FnOnce(&LhmSnapshot) -> T) -> Option<T> {
        let max_age =
            Duration::from_millis((3 * self.interval_ms.load(Ordering::Relaxed)).max(12_000));
        self.lhm.with_snapshot(max_age, read)
    }

    fn frame(&self, os: &mut OsMetrics, main: bool, overlay: bool) -> TelemetryFrame {
        let active = main || overlay;
        let timestamp_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        let mut cpu = os.cpu(main);
        let memory = os.memory(main);
        let network = if active { os.network() } else { Vec::new() };
        let mut disks = if main { os.disks() } else { Vec::new() };
        if main && let Some(info) = self.inventory.get() {
            add_disk_mounts(&mut disks, &info.drives);
        }

        let (mut gpus, mut sensors) = (Vec::new(), Vec::new());
        self.with_lhm(|lhm| {
            cpu.package_temp_c = lhm.cpu_package_temp_c;
            cpu.package_power_w = lhm.cpu_package_power_w;
            for disk in &mut disks {
                disk.temp_c = smart_drive(lhm, &disk.id).and_then(|drive| drive.temperature_c);
            }
            gpus.clone_from(&lhm.gpus);
            if main {
                let route = self.active_route.read().unwrap();
                if route.as_str() == "sensors" || self.sensors_requested.load(Ordering::Relaxed) {
                    sensors.clone_from(&lhm.sensors);
                } else if route.as_str() == "overview" {
                    let pinned = self.pinned_sensor_ids.read().unwrap();
                    sensors.extend(pinned.iter().filter_map(|id| {
                        lhm.sensors.iter().find(|sensor| sensor.id == *id).cloned()
                    }));
                }
            }
        });
        let fps = if active {
            self.present_mon.read().map_or_else(
                |_| FpsMetrics::with_status(FpsStatus::Idle),
                |snapshot| snapshot.fps.clone(),
            )
        } else {
            FpsMetrics::with_status(FpsStatus::Idle)
        };
        TelemetryFrame {
            timestamp_ms,
            cpu,
            gpus,
            memory,
            disks,
            network,
            fps,
            sensors,
        }
    }
}

fn clamp_interval(interval_ms: u64) -> u64 {
    interval_ms.clamp(250, 5000)
}

fn static_inventory() -> StaticSystemInfo {
    let inventory = drivers::inventory();
    StaticSystemInfo {
        capabilities: Capabilities {
            is_elevated: false,
            pawn_io_installed: false,
            lhm_connected: false,
            present_mon_available: false,
            mft_scan_available: false,
        },
        os_version: sysinfo::System::long_os_version().unwrap_or_default(),
        cpu_model: os_metrics::cpu_model(),
        memory_modules: inventory.memory_modules,
        displays: display::active_displays(),
        drives: inventory.drives,
        drivers: inventory.drivers,
    }
}

fn add_disk_mounts(disks: &mut Vec<DiskMetrics>, drives: &[DriveInfo]) {
    for drive in drives {
        let disk = match disks.iter().position(|disk| disk.id == drive.id) {
            Some(index) => &mut disks[index],
            None => {
                let index = disks.len();
                disks.push(DiskMetrics {
                    id: drive.id.clone(),
                    mount_points: Vec::new(),
                    read_bytes_per_sec: 0,
                    write_bytes_per_sec: 0,
                    active_time_pct: 0.0,
                    temp_c: None,
                });
                &mut disks[index]
            }
        };
        if !drive.mount_point.is_empty() && !disk.mount_points.contains(&drive.mount_point) {
            disk.mount_points.push(drive.mount_point.clone());
        }
    }
}

fn smart_drive<'a>(snapshot: &'a LhmSnapshot, id: &str) -> Option<&'a SmartDrive> {
    snapshot.smart_drives.iter().find(|drive| {
        drive
            .device_id
            .as_deref()
            .is_some_and(|device_id| device_id.eq_ignore_ascii_case(id))
    })
}

#[cfg(windows)]
fn wide_string(buffer: &[u16]) -> String {
    let length = buffer
        .iter()
        .position(|&unit| unit == 0)
        .unwrap_or(buffer.len());
    String::from_utf16_lossy(&buffer[..length])
}

#[derive(Default)]
struct SensorRanges {
    values: HashMap<String, (f64, f64)>,
}

impl SensorRanges {
    #[cfg(any(windows, test))]
    fn update(&mut self, sensors: &mut Vec<SensorReading>) {
        sensors.retain(|sensor| sensor.value.is_finite());
        for sensor in sensors {
            if let Some((min, max)) = self.values.get_mut(&sensor.id) {
                *min = min.min(sensor.value);
                *max = max.max(sensor.value);
                sensor.min = *min;
                sensor.max = *max;
            } else {
                self.values
                    .insert(sensor.id.clone(), (sensor.value, sensor.value));
                sensor.min = sensor.value;
                sensor.max = sensor.value;
            }
        }
    }

    fn reset(&mut self) {
        self.values.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contracts::SensorType;

    #[test]
    fn reset_restarts_sensor_range_at_next_sample() {
        let mut ranges = SensorRanges::default();
        let mut readings = vec![SensorReading {
            id: "cpu-temperature".to_owned(),
            hardware_group: "CPU".to_owned(),
            hardware_name: "CPU".to_owned(),
            sensor_type: SensorType::Temperature,
            name: "Package".to_owned(),
            value: 30.0,
            min: 0.0,
            max: 0.0,
            unit: "C".to_owned(),
        }];
        ranges.update(&mut readings);
        readings[0].value = 45.0;
        ranges.update(&mut readings);
        assert_eq!((readings[0].min, readings[0].max), (30.0, 45.0));

        ranges.reset();
        readings[0].value = 35.0;
        ranges.update(&mut readings);
        assert_eq!((readings[0].min, readings[0].max), (35.0, 35.0));
    }
}
