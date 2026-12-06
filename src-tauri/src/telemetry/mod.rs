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
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use tauri::{AppHandle, Manager, WebviewWindow, async_runtime, ipc::Channel};
use tokio::{sync::Notify, time::Instant};

use crate::contracts::{
    Capabilities, DiskMetrics, DriveInfo, FpsMetrics, SensorReading, StaticSystemInfo,
    TelemetryFrame,
};

use self::{
    lhm_bridge::{LhmSnapshot, SmartDrive},
    os_metrics::OsMetrics,
};

pub use lhm_bridge::LhmSnapshotStore;
pub use presentmon_bridge::PresentMonSnapshotStore;

const MIB: u64 = 1024 * 1024;
const DEFAULT_INTERVAL_MS: u64 = 1000;

pub struct Telemetry {
    shared: Arc<Shared>,
}

struct Shared {
    lhm: LhmSnapshotStore,
    present_mon: PresentMonSnapshotStore,
    inventory: OnceLock<StaticSystemInfo>,
    interval_ms: AtomicU64,
    stream: Mutex<Option<Arc<Subscription>>>,
    stream_changed: Notify,
    paused: AtomicBool,
    stopped: AtomicBool,
    sensor_ranges: Mutex<SensorRanges>,
}

struct Subscription {
    webview: WebviewWindow,
    channel: Channel<TelemetryFrame>,
}

impl Telemetry {
    pub fn new(lhm: LhmSnapshotStore, present_mon: PresentMonSnapshotStore) -> Self {
        Self {
            shared: Arc::new(Shared {
                lhm,
                present_mon,
                inventory: OnceLock::new(),
                interval_ms: AtomicU64::new(DEFAULT_INTERVAL_MS),
                stream: Mutex::new(None),
                stream_changed: Notify::new(),
                paused: AtomicBool::new(false),
                stopped: AtomicBool::new(false),
                sensor_ranges: Mutex::new(SensorRanges::default()),
            }),
        }
    }

    pub async fn static_system_info(&self) -> Result<StaticSystemInfo, String> {
        let shared = Arc::clone(&self.shared);
        tokio::task::spawn_blocking(move || {
            let mut info = shared.inventory.get_or_init(static_inventory).clone();
            let lhm = shared.lhm_snapshot();
            info.capabilities = Capabilities {
                is_elevated: capabilities::is_elevated(),
                pawn_io_installed: capabilities::pawn_io_installed(),
                lhm_connected: lhm.is_some(),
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
            if let Some(lhm) = lhm {
                for drive in &mut info.drives {
                    if let Some(smart) = smart_drive(&lhm, &drive.id) {
                        drive.smart_health_pct = smart.health_pct;
                        drive.smart_status = smart.status.clone();
                    }
                }
            }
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
        self.shared
            .interval_ms
            .store(clamp_interval(interval_ms), Ordering::Relaxed);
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
        self.shared.stream_changed.notify_one();
        !was_paused
    }

    pub fn stop(&self) {
        self.shared.stopped.store(true, Ordering::Relaxed);
        self.shared.stream_changed.notify_one();
    }

    pub fn set_interval(&self, interval_ms: u64) {
        let interval_ms = clamp_interval(interval_ms);
        if self.shared.interval_ms.swap(interval_ms, Ordering::Relaxed) != interval_ms {
            self.shared.stream_changed.notify_one();
        }
    }

    // Call on PageLoadEvent::Started to also release subscriptions before a WebView reload.
    pub fn stop_stream(&self, webview_label: &str) {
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
        self.shared
            .sensor_ranges
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .reset();
    }
}

impl Shared {
    async fn broadcast(self: Arc<Self>, app: AppHandle) {
        let mut os = OsMetrics::new();
        let mut last_sample = Instant::now();
        let mut tooltip_at = last_sample;
        loop {
            let changed = self.stream_changed.notified();
            if self.stopped.load(Ordering::Relaxed) {
                return;
            }
            if self.paused.load(Ordering::Relaxed) {
                changed.await;
                continue;
            }
            let interval = Duration::from_millis(self.interval_ms.load(Ordering::Relaxed));
            tokio::select! {
                biased;
                _ = changed => continue,
                _ = tokio::time::sleep_until(last_sample + interval) => {}
            }

            last_sample = Instant::now();
            let frame = self.frame(&mut os);
            if last_sample >= tooltip_at {
                crate::desktop::publish_tooltip(&app, &frame);
                tooltip_at = last_sample + Duration::from_secs(2);
            }
            crate::desktop::publish_overlay(&app, &frame);

            let subscription = self
                .stream
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            if let Some(subscription) = subscription
                && (app
                    .get_webview_window(subscription.webview.label())
                    .is_none()
                    || (subscription.webview.is_visible().unwrap_or(false)
                        && subscription.channel.send(frame).is_err()))
            {
                let mut stream = self.stream.lock().unwrap_or_else(|e| e.into_inner());
                if stream
                    .as_ref()
                    .is_some_and(|current| Arc::ptr_eq(current, &subscription))
                {
                    *stream = None;
                }
            }
        }
    }

    fn lhm_snapshot(&self) -> Option<LhmSnapshot> {
        self.lhm
            .read()
            .ok()
            .filter(|snapshot| snapshot.is_connected())
            .map(|snapshot| snapshot.clone())
    }

    fn frame(&self, os: &mut OsMetrics) -> TelemetryFrame {
        let timestamp_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        let mut cpu = os.cpu();
        let memory = os.memory();
        let network = os.network();
        let mut disks = os.disks();
        if let Some(info) = self.inventory.get() {
            add_disk_mounts(&mut disks, &info.drives);
        }

        let (mut gpus, mut sensors) = (Vec::new(), Vec::new());
        if let Some(lhm) = self.lhm_snapshot() {
            cpu.package_temp_c = lhm.cpu_package_temp_c;
            cpu.package_power_w = lhm.cpu_package_power_w;
            for disk in &mut disks {
                disk.temp_c = smart_drive(&lhm, &disk.id).and_then(|drive| drive.temperature_c);
            }
            gpus = lhm.gpus;
            sensors = lhm.sensors;
        }
        self.sensor_ranges
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .update(&mut sensors);
        let fps = self
            .present_mon
            .read()
            .ok()
            .filter(|snapshot| snapshot.available)
            .map_or_else(empty_fps, |snapshot| snapshot.fps.clone());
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

fn empty_fps() -> FpsMetrics {
    FpsMetrics {
        active_process: None,
        current_fps: None,
        one_percent_low_fps: None,
        avg_frame_time_ms: None,
        gpu_busy_ms: None,
    }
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
    fn update(&mut self, sensors: &mut Vec<SensorReading>) {
        sensors.retain(|sensor| sensor.value.is_finite());
        for sensor in sensors {
            let (min, max) = self
                .values
                .entry(sensor.id.clone())
                .or_insert((sensor.value, sensor.value));
            *min = min.min(sensor.value);
            *max = max.max(sensor.value);
            sensor.min = *min;
            sensor.max = *max;
        }
    }

    fn reset(&mut self) {
        self.values.clear();
    }
}
