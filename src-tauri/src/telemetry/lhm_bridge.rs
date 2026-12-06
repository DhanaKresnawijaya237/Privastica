use crate::contracts::{GpuMetrics, SensorReading, SensorType, SmartStatus};
use serde::Deserialize;
use std::{
    collections::BTreeMap,
    sync::{Arc, RwLock},
    time::{Duration, Instant},
};

pub type LhmSnapshotStore = Arc<RwLock<LhmSnapshot>>;

#[derive(Clone, Debug, Default)]
pub struct LhmSnapshot {
    pub captured_at: Option<Instant>,
    pub cpu_package_temp_c: Option<f64>,
    pub cpu_package_power_w: Option<f64>,
    pub gpus: Vec<GpuMetrics>,
    pub sensors: Vec<SensorReading>,
    pub smart_drives: Vec<SmartDrive>,
}

impl LhmSnapshot {
    pub fn is_connected(&self) -> bool {
        self.captured_at
            .is_some_and(|received| received.elapsed() < Duration::from_secs(5))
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
    let frame: Frame = serde_json::from_slice(line).ok()?;
    if !frame.status.ok || frame.status.sensor_count != frame.sensors.len() {
        return None;
    }

    let mut cpu = Vec::new();
    let mut gpus = BTreeMap::<&str, Vec<&WireSensor>>::new();
    for sensor in &frame.sensors {
        if !sensor.value.is_finite() {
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
    use std::sync::Arc;
    use tauri::AppHandle;
    use tauri_plugin_shell::process::CommandEvent;
    use tokio::{sync::watch, time};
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

    pub struct LhmBridge(watch::Sender<bool>);

    impl LhmBridge {
        pub fn stop(&self) {
            let _ = self.0.send(true);
        }
    }

    pub(crate) fn start(
        app: AppHandle,
        store: LhmSnapshotStore,
        job: Arc<KillOnCloseJob>,
    ) -> LhmBridge {
        let (stop, mut stopped) = watch::channel(false);
        tauri::async_runtime::spawn(async move {
            for delay in [0, 1, 3, 10, 10, 10] {
                tokio::select! {
                    biased;
                    _ = stopped.changed() => return,
                    _ = time::sleep(Duration::from_secs(delay)) => {}
                }

                let (mut events, mut child) = match crate::telemetry::sidecar(&app, "lhm-bridge")
                    .and_then(|command| command.args(["--interval", "1000"]).spawn())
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

                loop {
                    let event = tokio::select! {
                        biased;
                        _ = stopped.changed() => {
                            let _ = child.write(b"{\"cmd\":\"shutdown\"}\n");
                            return;
                        }
                        event = events.recv() => event,
                    };
                    match event {
                        Some(CommandEvent::Stdout(bytes)) => {
                            if let Some(snapshot) = parse_line(&bytes)
                                && let Ok(mut current) = store.write()
                            {
                                *current = snapshot;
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
        LhmBridge(stop)
    }
}
