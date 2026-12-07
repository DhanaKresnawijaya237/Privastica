use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct TelemetryFrame {
    pub timestamp_ms: u64,
    pub cpu: CpuMetrics,
    pub gpus: Vec<GpuMetrics>,
    pub memory: MemoryMetrics,
    pub disks: Vec<DiskMetrics>,
    pub network: Vec<NetworkMetrics>,
    pub fps: FpsMetrics,
    pub sensors: Vec<SensorReading>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct CpuMetrics {
    pub total_usage_pct: f64,
    pub core_usages_pct: Vec<f64>,
    pub clock_mhz: f64,
    pub package_temp_c: Option<f64>,
    pub package_power_w: Option<f64>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GpuMetrics {
    pub id: String,
    pub name: String,
    pub usage_pct: f64,
    pub core_clock_mhz: Option<f64>,
    pub mem_clock_mhz: Option<f64>,
    pub temp_c: Option<f64>,
    pub hotspot_temp_c: Option<f64>,
    pub power_w: Option<f64>,
    pub fan_rpm: Option<f64>,
    pub fan_pct: Option<f64>,
    pub vram_used_mb: u64,
    pub vram_total_mb: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct MemoryMetrics {
    pub used_mb: u64,
    pub total_mb: u64,
    pub available_mb: u64,
    pub cached_mb: u64,
    pub committed_mb: u64,
    pub swap_used_mb: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DiskMetrics {
    pub id: String,
    pub mount_points: Vec<String>,
    pub read_bytes_per_sec: u64,
    pub write_bytes_per_sec: u64,
    pub active_time_pct: f64,
    pub temp_c: Option<f64>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NetworkMetrics {
    pub interface_name: String,
    pub link_speed_mbps: u64,
    pub rx_bytes_per_sec: u64,
    pub tx_bytes_per_sec: u64,
    pub is_up: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct FpsMetrics {
    pub active_process: Option<String>,
    pub current_fps: Option<f64>,
    pub one_percent_low_fps: Option<f64>,
    pub avg_frame_time_ms: Option<f64>,
    pub gpu_busy_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<FpsStatus>,
}

impl FpsMetrics {
    pub(crate) fn with_status(status: FpsStatus) -> Self {
        Self {
            status: Some(status),
            ..Default::default()
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum FpsStatus {
    Active,
    Idle,
    NoPermission,
    MissingBinary,
    Paused,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SensorReading {
    pub id: String,
    pub hardware_group: String,
    pub hardware_name: String,
    pub sensor_type: SensorType,
    pub name: String,
    pub value: f64,
    pub min: f64,
    pub max: f64,
    pub unit: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub enum SensorType {
    Temperature,
    Clock,
    Load,
    Voltage,
    Power,
    Fan,
    Data,
    Throughput,
    Other,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StaticSystemInfo {
    pub capabilities: Capabilities,
    pub os_version: String,
    pub cpu_model: String,
    pub memory_modules: Vec<MemoryModule>,
    pub displays: Vec<DisplayInfo>,
    pub drives: Vec<DriveInfo>,
    pub drivers: Vec<DriverInfo>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub is_elevated: bool,
    pub pawn_io_installed: bool,
    pub lhm_connected: bool,
    pub present_mon_available: bool,
    pub mft_scan_available: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MemoryModule {
    pub slot: String,
    pub capacity_mb: u64,
    pub speed_mhz: u32,
    pub manufacturer: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DisplayInfo {
    pub id: String,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub refresh_rate_hz: f64,
    pub hdr_enabled: bool,
    pub bits_per_color: u8,
    pub is_primary: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DriveInfo {
    pub id: String,
    pub model: String,
    pub mount_point: String,
    pub file_system: String,
    pub total_bytes: u64,
    pub free_bytes: u64,
    pub smart_health_pct: Option<f64>,
    pub smart_status: SmartStatus,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DriverInfo {
    pub device_name: String,
    pub device_class: String,
    pub version: String,
    pub date: String,
    pub provider: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub enum SmartStatus {
    Healthy,
    Warning,
    Critical,
    Unknown,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[serde(rename_all = "camelCase")]
#[repr(u8)]
pub enum FileCategory {
    Apps,
    Media,
    Documents,
    Dev,
    System,
    Cache,
    Archives,
    Other,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StorageNode {
    pub id: u32,
    pub parent_id: Option<u32>,
    pub name: String,
    pub is_dir: bool,
    pub size_bytes: u64,
    pub file_count: u64,
    pub category: FileCategory,
    pub children_ids: Vec<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified_unix: Option<u32>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ScanMethod {
    Mft,
    Usn,
    Walk,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum StorageScanEvent {
    Progress {
        scanned_files: u64,
        scanned_bytes: u64,
        method: ScanMethod,
    },
    Complete {
        root_id: u32,
        total_bytes: u64,
        duration_ms: u64,
        method: ScanMethod,
        #[serde(skip_serializing_if = "Option::is_none")]
        fallback_reason: Option<String>,
    },
    Error {
        message: String,
    },
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StorageSubtreeResponse {
    pub root_id: u32,
    pub breadcrumb: Vec<StorageBreadcrumb>,
    pub nodes: Vec<StorageNode>,
    pub total_drive_bytes: u64,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub category_totals: std::collections::BTreeMap<FileCategory, u64>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum StorageGroupBy {
    #[default]
    Folders,
    Category,
    Extension,
    Age,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum StorageFilterPreset {
    #[default]
    #[serde(rename = "all")]
    All,
    #[serde(rename = "dev_caches")]
    DevCaches,
    #[serde(rename = "temp_caches")]
    TempCaches,
    #[serde(rename = "large_1gb")]
    Large1Gb,
    #[serde(rename = "stale_6mo")]
    Stale6Mo,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct BloatBucket {
    pub total_bytes: u64,
    pub item_count: u64,
    pub top_nodes: Vec<StorageNode>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct BloatSummary {
    pub dev_caches: BloatBucket,
    pub temp_caches: BloatBucket,
    pub large_files: BloatBucket,
    pub stale_files: BloatBucket,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StorageSearchHit {
    pub node: StorageNode,
    pub path: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct StorageSearchResponse {
    pub hits: Vec<StorageSearchHit>,
    pub truncated: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StorageBreadcrumb {
    pub id: u32,
    pub name: String,
    pub size_bytes: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CachedDriveSummary {
    pub drive: String,
    pub root_id: u32,
    pub total_bytes: u64,
    pub duration_ms: u64,
    pub method: ScanMethod,
    pub scanned_at_unix: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback_reason: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::de::DeserializeOwned;
    use serde_json::{Value, json};

    fn assert_round_trip<T: DeserializeOwned + Serialize>(expected: Value) -> Value {
        let decoded: T = serde_json::from_value(expected.clone()).unwrap();
        let encoded = serde_json::to_value(&decoded).unwrap();
        assert_eq!(encoded, expected);
        encoded
    }

    #[test]
    fn telemetry_contracts() {
        let cpu = assert_round_trip::<CpuMetrics>(json!({
            "totalUsagePct": 32.5, "coreUsagesPct": [25.0, 40.0], "clockMhz": 4400.0,
            "packageTempC": null, "packagePowerW": 65.0
        }));
        let gpu = assert_round_trip::<GpuMetrics>(json!({
            "id": "gpu0", "name": "GPU", "usagePct": 32.0, "coreClockMhz": 1800.0,
            "memClockMhz": 1200.0, "tempC": 52.5, "hotspotTempC": 60.0, "powerW": 98.5,
            "fanRpm": null, "fanPct": null, "vramUsedMb": 2048, "vramTotalMb": 8192
        }));
        let memory = assert_round_trip::<MemoryMetrics>(json!({
            "usedMb": 8192, "totalMb": 32768, "availableMb": 24576, "cachedMb": 4096,
            "committedMb": 10240, "swapUsedMb": 0
        }));
        let disk = assert_round_trip::<DiskMetrics>(json!({
            "id": "PhysicalDrive0", "mountPoints": ["C:\\"], "readBytesPerSec": 5500,
            "writeBytesPerSec": 200, "activeTimePct": 6.5, "tempC": null
        }));
        let network = assert_round_trip::<NetworkMetrics>(json!({
            "interfaceName": "Ethernet", "linkSpeedMbps": 2500, "rxBytesPerSec": 128000,
            "txBytesPerSec": 2000, "isUp": true
        }));
        let fps = assert_round_trip::<FpsMetrics>(json!({
            "activeProcess": "game.exe", "currentFps": 120.0, "onePercentLowFps": 90.0,
            "avgFrameTimeMs": 8.5, "gpuBusyMs": 7.0
        }));
        let sensor = assert_round_trip::<SensorReading>(json!({
            "id": "/cpu/0/temperature/0", "hardwareGroup": "CPU", "hardwareName": "CPU",
            "sensorType": "Temperature", "name": "Package", "value": 65.0,
            "min": 50.0, "max": 70.0, "unit": "°C"
        }));
        assert_round_trip::<TelemetryFrame>(json!({
            "timestampMs": 1_700_000_000_000u64, "cpu": cpu, "gpus": [gpu], "memory": memory,
            "disks": [disk], "network": [network], "fps": fps, "sensors": [sensor]
        }));
    }

    #[test]
    fn system_contracts() {
        let capabilities = assert_round_trip::<Capabilities>(json!({
            "isElevated": false, "pawnIoInstalled": true, "lhmConnected": true,
            "presentMonAvailable": true, "mftScanAvailable": false
        }));
        let memory = assert_round_trip::<MemoryModule>(json!({
            "slot": "A2", "capacityMb": 16384, "speedMhz": 6000, "manufacturer": "Example"
        }));
        let display = assert_round_trip::<DisplayInfo>(json!({
            "id": "display0", "name": "Display", "width": 2560, "height": 1440,
            "refreshRateHz": 144.0, "hdrEnabled": true, "bitsPerColor": 10, "isPrimary": true
        }));
        let drive = assert_round_trip::<DriveInfo>(json!({
            "id": "PhysicalDrive0", "model": "SSD", "mountPoint": "C:\\", "fileSystem": "NTFS",
            "totalBytes": 1_000_000_000_000u64, "freeBytes": 250_000_000_000u64,
            "smartHealthPct": null, "smartStatus": "Unknown"
        }));
        let driver = assert_round_trip::<DriverInfo>(json!({
            "deviceName": "GPU", "deviceClass": "Display", "version": "1.0.0",
            "date": "2026-01-15", "provider": "Example"
        }));
        assert_round_trip::<StaticSystemInfo>(json!({
            "capabilities": capabilities, "osVersion": "Windows 11", "cpuModel": "CPU",
            "memoryModules": [memory], "displays": [display], "drives": [drive], "drivers": [driver]
        }));
    }

    #[test]
    fn storage_contracts() {
        let node = assert_round_trip::<StorageNode>(json!({
            "id": 0, "parentId": null, "name": "C:\\", "isDir": true, "sizeBytes": 8192,
            "fileCount": 1, "category": "system", "childrenIds": [1]
        }));
        let breadcrumb = assert_round_trip::<StorageBreadcrumb>(json!({
            "id": 0, "name": "C:\\", "sizeBytes": 8192
        }));
        assert_round_trip::<StorageSubtreeResponse>(json!({
            "rootId": 0, "breadcrumb": [breadcrumb], "nodes": [node], "totalDriveBytes": 16384
        }));
        assert_round_trip::<StorageScanEvent>(json!({
            "type": "progress", "scannedFiles": 1, "scannedBytes": 8192, "method": "walk"
        }));
        assert_round_trip::<StorageScanEvent>(json!({
            "type": "complete", "rootId": 0, "totalBytes": 8192, "durationMs": 100, "method": "mft"
        }));
        assert_round_trip::<StorageScanEvent>(
            json!({ "type": "error", "message": "Drive offline" }),
        );
    }
}
