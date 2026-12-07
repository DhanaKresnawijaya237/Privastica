use crate::contracts::{GpuMetrics, SensorReading, SensorType, SmartStatus};
use serde::Deserialize;
use std::{
    collections::BTreeMap,
    sync::{Arc, RwLock},
    time::{Duration, Instant},
};

#[derive(Clone, Default)]
pub struct LhmSnapshotStore(Arc<RwLock<(LhmSnapshot, super::SensorRanges)>>);

impl LhmSnapshotStore {
    pub(super) fn with_snapshot<T>(
        &self,
        max_age: Duration,
        read: impl FnOnce(&LhmSnapshot) -> T,
    ) -> Option<T> {
        let current = self.0.read().ok()?;
        let snapshot = &current.0;
        snapshot.is_connected(max_age).then(|| read(snapshot))
    }

    pub(super) fn reset_sensor_minmax(&self) {
        if let Ok(mut current) = self.0.write() {
            current.1.reset();
        }
    }

    #[cfg(windows)]
    fn update(&self, mut snapshot: LhmSnapshot) {
        if let Ok(mut current) = self.0.write() {
            current.1.update(&mut snapshot.sensors);
            current.0 = snapshot;
        }
    }
}

#[derive(Debug, Default)]
pub struct LhmSnapshot {
    pub captured_at: Option<Instant>,
    pub cpu_package_temp_c: Option<f64>,
    pub cpu_package_power_w: Option<f64>,
    pub gpus: Vec<GpuMetrics>,
    pub sensors: Vec<SensorReading>,
    pub smart_drives: Vec<SmartDrive>,
}

impl LhmSnapshot {
    pub fn is_connected(&self, max_age: Duration) -> bool {
        self.captured_at
            .is_some_and(|received| received.elapsed() < max_age)
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartDrive {
    pub name: String,
    pub device_id: Option<String>,
    pub temperature_c: Option<f64>,
    pub health_pct: Option<f64>,
    pub status: SmartStatus,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Frame {
    #[serde(rename = "timestampMs")]
    _timestamp_ms: u64,
    sensors: Vec<WireSensor>,
    smart_drives: Vec<SmartDrive>,
    status: FrameStatus,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FrameStatus {
    ok: bool,
    #[serde(rename = "isAdmin")]
    _is_admin: bool,
    sensor_count: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireSensor {
    id: String,
    hardware_id: Option<String>,
    hardware_group: String,
    hardware_name: String,
    sensor_type: String,
    name: String,
    value: f64,
    min: Option<f64>,
    max: Option<f64>,
    unit: String,
}

impl WireSensor {
    fn hardware_id(&self) -> &str {
        self.hardware_id.as_deref().unwrap_or_else(|| {
            self.id
                .rsplitn(3, '/')
                .nth(2)
                .filter(|id| !id.is_empty())
                .unwrap_or(&self.hardware_name)
        })
    }

    fn reading(self) -> SensorReading {
        let sensor_type = match self.sensor_type.as_str() {
            "Temperature" => SensorType::Temperature,
            "Clock" => SensorType::Clock,
            "Load" => SensorType::Load,
            "Voltage" => SensorType::Voltage,
            "Power" => SensorType::Power,
            "Fan" => SensorType::Fan,
            "Data" | "SmallData" => SensorType::Data,
            "Throughput" => SensorType::Throughput,
            _ => SensorType::Other,
        };
        SensorReading {
            id: self.id,
            hardware_group: self.hardware_group,
            hardware_name: self.hardware_name,
            sensor_type,
            name: self.name,
            value: self.value,
            min: self.min.unwrap_or(self.value),
            max: self.max.unwrap_or(self.value),
            unit: self.unit,
        }
    }
}

fn parse_line(line: &[u8]) -> Option<LhmSnapshot> {
    let frame: Frame = match serde_json::from_slice(line) {
        Ok(frame) => frame,
        Err(error) => {
            eprintln!(
                "Hardware sidecar frame failed to deserialize ({} bytes): {error}",
                line.len()
            );
            return None;
        }
    };
    if !frame.status.ok || frame.status.sensor_count != frame.sensors.len() {
        eprintln!(
            "Hardware sidecar frame rejected: ok={}, sensor_count={}, actual={}",
            frame.status.ok,
            frame.status.sensor_count,
            frame.sensors.len()
        );
        return None;
    }

    let mut cpu = Vec::new();
    let mut gpus = BTreeMap::<&str, Vec<&WireSensor>>::new();
    for sensor in &frame.sensors {
        if !sensor.value.is_finite() {
            eprintln!(
                "Hardware sidecar frame rejected: non-finite value for sensor {}",
                sensor.id
            );
            return None;
        }
        if sensor.hardware_group.eq_ignore_ascii_case("CPU") {
            cpu.push(sensor);
        } else if sensor.hardware_group.eq_ignore_ascii_case("GPU") {
            gpus.entry(sensor.hardware_id()).or_default().push(sensor);
        }
    }

    Some(LhmSnapshot {
        captured_at: Some(Instant::now()),
        cpu_package_temp_c: named_sensor(
            &cpu,
            "Temperature",
            &["CPU Package", "Package", "Core (Tdie)", "Core (Tctl/Tdie)"],
        )
        .map(|sensor| sensor.value),
        cpu_package_power_w: named_sensor(&cpu, "Power", &["CPU Package", "Package"])
            .map(|sensor| sensor.value),
        gpus: gpus
            .into_iter()
            .map(|(id, sensors)| gpu_summary(id, &sensors))
            .collect(),
        sensors: frame.sensors.into_iter().map(WireSensor::reading).collect(),
        smart_drives: frame.smart_drives,
    })
}

fn named_sensor<'a>(
    sensors: &[&'a WireSensor],
    sensor_type: &str,
    names: &[&str],
) -> Option<&'a WireSensor> {
    names.iter().find_map(|name| {
        sensors.iter().copied().find(|sensor| {
            sensor.sensor_type == sensor_type && sensor.name.eq_ignore_ascii_case(name)
        })
    })
}

fn gpu_summary(id: &str, sensors: &[&WireSensor]) -> GpuMetrics {
    let value = |sensor_type, names: &[&str]| {
        named_sensor(sensors, sensor_type, names).map(|sensor| sensor.value)
    };
    let memory = |names: &[&str]| {
        named_sensor(sensors, "SmallData", names)
            .or_else(|| named_sensor(sensors, "Data", names))
            .map(|sensor| match sensor.unit.as_str() {
                "GB" | "GiB" => (sensor.value * 1024.0) as u64,
                _ => sensor.value as u64,
            })
            .unwrap_or_default()
    };

    GpuMetrics {
        id: id.to_owned(),
        name: sensors[0].hardware_name.clone(),
        usage_pct: value("Load", &["GPU Core", "GPU Total"]).unwrap_or_default(),
        core_clock_mhz: value("Clock", &["GPU Core"]),
        mem_clock_mhz: value("Clock", &["GPU Memory"]),
        temp_c: value("Temperature", &["GPU Core"]),
        hotspot_temp_c: value("Temperature", &["GPU Hot Spot", "GPU Hotspot"]),
        power_w: value(
            "Power",
            &["GPU Total", "GPU Package", "GPU Power", "GPU PPT"],
        ),
        fan_rpm: sensors
            .iter()
            .find(|sensor| sensor.sensor_type == "Fan")
            .map(|sensor| sensor.value),
        fan_pct: sensors
            .iter()
            .find(|sensor| sensor.sensor_type == "Control")
            .map(|sensor| sensor.value),
        vram_used_mb: memory(&["GPU Memory Used", "D3D Dedicated Memory Used"]),
        vram_total_mb: memory(&["GPU Memory Total", "D3D Dedicated Memory Total"]),
    }
}

#[cfg(windows)]
pub use process::LhmBridge;
#[cfg(windows)]
pub(crate) use process::{KillOnCloseJob, start};

#[cfg(windows)]
mod process {
    use super::{Duration, LhmSnapshotStore, parse_line};
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::sync::{Arc, Mutex};
    use tauri::AppHandle;
    use tauri_plugin_shell::process::{CommandChild, CommandEvent};
    use tokio::{
        sync::{Notify, mpsc, watch},
        time,
    };
    use windows::{
        Win32::{
            Foundation::HANDLE,
            System::{
                JobObjects::{
                    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
                    SetInformationJobObject, TerminateJobObject,
                },
                Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE},
            },
        },
        core::PCWSTR,
    };

    pub struct KillOnCloseJob(OwnedHandle);

    impl KillOnCloseJob {
        pub fn new() -> windows::core::Result<Self> {
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            // The unnamed job is non-inheritable and owned exclusively by the app.
            unsafe {
                let handle = CreateJobObjectW(None, PCWSTR::null())?;
                let job = Self(OwnedHandle::from_raw_handle(handle.0));
                SetInformationJobObject(
                    HANDLE(job.0.as_raw_handle()),
                    JobObjectExtendedLimitInformation,
                    (&raw const limits).cast(),
                    size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )?;
                Ok(job)
            }
        }

        pub fn assign_process(&self, pid: u32) -> windows::core::Result<()> {
            // Acquire exactly the process rights required for job assignment.
            unsafe {
                let handle = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, pid)?;
                let process = OwnedHandle::from_raw_handle(handle.0);
                AssignProcessToJobObject(
                    HANDLE(self.0.as_raw_handle()),
                    HANDLE(process.as_raw_handle()),
                )
            }
        }

        pub fn terminate(&self) {
            // The app owns this job and calls this only during shutdown.
            let _ = unsafe { TerminateJobObject(HANDLE(self.0.as_raw_handle()), 0) };
        }
    }

    struct Sampling {
        interval_ms: u64,
        paused: bool,
        tray: bool,
    }

    impl Sampling {
        fn interval_command(&self) -> String {
            format!("{{\"cmd\":\"interval\",\"ms\":{}}}\n", self.interval_ms)
        }

        fn pause_command(&self) -> String {
            format!("{{\"cmd\":\"pause\",\"paused\":{}}}\n", self.paused)
        }

        fn mode_command(&self) -> String {
            let mode = if self.tray { "tray" } else { "active" };
            format!("{{\"cmd\":\"mode\",\"mode\":\"{mode}\"}}\n")
        }
    }

    pub struct LhmBridge {
        stop: watch::Sender<bool>,
        commands: mpsc::Sender<String>,
        sampling: Arc<Mutex<Sampling>>,
        resync: Arc<Notify>,
    }

    impl LhmBridge {
        pub fn stop(&self) {
            let _ = self.stop.send(true);
        }

        pub fn set_interval(&self, interval_ms: u64) {
            let mut sampling = self.sampling.lock().unwrap();
            sampling.interval_ms = interval_ms;
            self.send(sampling.interval_command());
        }

        pub fn set_paused(&self, paused: bool) {
            let mut sampling = self.sampling.lock().unwrap();
            sampling.paused = paused;
            self.send(sampling.pause_command());
        }

        pub fn set_tray_mode(&self, is_tray: impl FnOnce() -> bool) {
            let mut sampling = self.sampling.lock().unwrap();
            let tray = is_tray();
            if sampling.tray != tray {
                sampling.tray = tray;
                self.send(sampling.mode_command());
            }
        }

        fn send(&self, command: String) {
            if matches!(
                self.commands.try_send(command),
                Err(mpsc::error::TrySendError::Full(_))
            ) {
                self.resync.notify_one();
            }
        }
    }

    fn sync_sampling(
        desired: &Mutex<Sampling>,
        pending: &mut mpsc::Receiver<String>,
        child: &mut CommandChild,
    ) -> bool {
        // Drop stale queued changes after a restart or a burst of settings updates.
        let commands = {
            let desired = desired.lock().unwrap();
            while pending.try_recv().is_ok() {}
            [
                desired.mode_command(),
                desired.interval_command(),
                desired.pause_command(),
            ]
        };
        commands
            .iter()
            .all(|command| child.write(command.as_bytes()).is_ok())
    }

    pub(crate) fn start(
        app: AppHandle,
        store: LhmSnapshotStore,
        job: Arc<KillOnCloseJob>,
        interval_ms: u64,
        tray: bool,
    ) -> LhmBridge {
        let (stop, mut stopped) = watch::channel(false);
        let (commands, mut pending) = mpsc::channel::<String>(16);
        let resync = Arc::new(Notify::new());
        let overflow = resync.clone();
        let sampling = Arc::new(Mutex::new(Sampling {
            interval_ms,
            paused: false,
            tray,
        }));
        let desired = sampling.clone();
        tauri::async_runtime::spawn(async move {
            const FAST_BACKOFF_SECS: [u64; 4] = [0, 1, 3, 10];
            const STEADY_RETRY_SECS: u64 = 30;
            let mut attempt = 0usize;
            loop {
                let delay = FAST_BACKOFF_SECS
                    .get(attempt)
                    .copied()
                    .unwrap_or(STEADY_RETRY_SECS);
                attempt = attempt.saturating_add(1);
                tokio::select! {
                    biased;
                    _ = stopped.changed() => return,
                    _ = time::sleep(Duration::from_secs(delay)) => {}
                }

                let (mut events, mut child) = match crate::telemetry::sidecar(&app, "lhm-bridge")
                    .map(|command| command.env("DOTNET_GCConserveMemory", "9"))
                    .and_then(|command| command.spawn())
                {
                    Ok(process) => process,
                    Err(error) => {
                        eprintln!("Could not start the hardware sidecar: {error}");
                        continue;
                    }
                };
                let pid = child.pid();
                if let Err(error) = job.assign_process(pid) {
                    let _ = child.kill();
                    eprintln!("Could not attach the hardware sidecar to its job: {error}");
                    continue;
                }

                if !sync_sampling(&desired, &mut pending, &mut child) {
                    eprintln!("Could not send initial sampling configuration to the hardware sidecar.");
                    let _ = child.kill();
                    continue;
                }

                loop {
                    let event = tokio::select! {
                        biased;
                        _ = stopped.changed() => {
                            let _ = child.write(b"{\"cmd\":\"shutdown\"}\n");
                            return;
                        }
                        _ = overflow.notified() => {
                            if !sync_sampling(&desired, &mut pending, &mut child) {
                                let _ = child.kill();
                                break;
                            }
                            continue;
                        }
                        Some(command) = pending.recv() => {
                            if let Err(error) = child.write(command.as_bytes()) {
                                eprintln!("Could not write to the hardware sidecar: {error}");
                                let _ = child.kill();
                                break;
                            }
                            continue;
                        }
                        event = events.recv() => event,
                    };
                    match event {
                        Some(CommandEvent::Stdout(bytes)) => {
                            if let Some(snapshot) = parse_line(&bytes) {
                                attempt = 0;
                                store.update(snapshot);
                            }
                        }
                        Some(CommandEvent::Stderr(bytes)) => {
                            eprintln!(
                                "Hardware sidecar: {}",
                                String::from_utf8_lossy(&bytes).trim_end()
                            );
                        }
                        Some(CommandEvent::Terminated(exit)) => {
                            eprintln!("Hardware sidecar exited with code {:?}", exit.code);
                            break;
                        }
                        Some(CommandEvent::Error(error)) => {
                            let _ = child.kill();
                            eprintln!("Hardware sidecar process error: {error}");
                            break;
                        }
                        None => {
                            let _ = child.kill();
                            break;
                        }
                        _ => {}
                    }
                }
            }
        });
        LhmBridge {
            stop,
            commands,
            sampling,
            resync,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn maps_summary_and_keeps_flat_sensors() {
        let sensor = |id, group, name, kind, value, unit| {
            json!({"id": id, "hardwareGroup": group, "hardwareName": "Example",
                "name": name, "sensorType": kind, "value": value, "unit": unit})
        };
        let frame = json!({
            "timestampMs": 42,
            "sensors": [
                sensor("/cpu/0/temperature/0", "CPU", "Core (Tctl/Tdie)", "Temperature", 53.0, "°C"),
                sensor("/cpu/0/power/0", "CPU", "Package", "Power", 60.0, "W"),
                sensor("/gpu-amd/0/load/0", "GPU", "GPU Core", "Load", 90.0, "%"),
                sensor("/gpu-amd/0/temperature/7", "GPU", "GPU Hot Spot", "Temperature", 66.0, "°C"),
                sensor("/gpu-amd/0/data/0", "GPU", "GPU Memory Total", "Data", 8.0, "GiB"),
                sensor("/gpu-amd/0/control/0", "GPU", "GPU Fan", "Control", 40.0, "%"),
                sensor("/gpu-amd/1/load/0", "GPU", "GPU Core", "Load", 15.0, "%"),
            ],
            "smartDrives": [{"name": "SSD", "deviceId": "PhysicalDrive3", "temperatureC": 33,
                "healthPct": 90, "status": "Healthy"}],
            "status": {"ok": true, "isAdmin": false, "sensorCount": 7},
        });
        let snapshot = parse_line(&serde_json::to_vec(&frame).unwrap()).unwrap();
        assert!(snapshot.is_connected(Duration::from_secs(5)));
        assert_eq!(snapshot.cpu_package_temp_c, Some(53.0));
        assert_eq!(snapshot.cpu_package_power_w, Some(60.0));
        assert_eq!(snapshot.sensors.len(), 7);
        assert_eq!(snapshot.sensors[0].min, 53.0);
        assert_eq!(snapshot.gpus.len(), 2);
        assert_eq!(snapshot.gpus[0].hotspot_temp_c, Some(66.0));
        assert_eq!(snapshot.gpus[0].vram_total_mb, 8192);
        assert_eq!(snapshot.gpus[0].fan_pct, Some(40.0));
        assert_eq!(snapshot.gpus[1].usage_pct, 15.0);
        assert_eq!(
            snapshot.smart_drives[0].device_id.as_deref(),
            Some("PhysicalDrive3")
        );
        assert!(matches!(
            snapshot.smart_drives[0].status,
            SmartStatus::Healthy
        ));
    }

    #[test]
    fn rejects_malformed_frames_and_nonfinite_values() {
        let frame = r#"{"timestampMs":0,"sensors":[{"id":"x","hardwareGroup":"CPU","hardwareName":"y","sensorType":"Temperature","name":"CPU Package","value":VALUE,"unit":"C"}],"smartDrives":[],"status":{"ok":true,"isAdmin":false,"sensorCount":1}}"#;
        assert!(parse_line(b"truncated{").is_none());
        for invalid in ["NaN", "Infinity", "-Infinity", "1e999", "null", "\"NaN\""] {
            assert!(parse_line(frame.replace("VALUE", invalid).as_bytes()).is_none());
        }
        assert!(!LhmSnapshot::default().is_connected(Duration::from_secs(5)));
        assert!(
            !LhmSnapshot {
                captured_at: Some(Instant::now() - Duration::from_secs(5)),
                ..Default::default()
            }
            .is_connected(Duration::from_secs(5))
        );
    }
}
