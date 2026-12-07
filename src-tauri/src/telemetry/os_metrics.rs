use std::time::{Duration, Instant};

use sysinfo::{CpuRefreshKind, RefreshKind, System};

use crate::contracts::{CpuMetrics, DiskMetrics, MemoryMetrics, NetworkMetrics};

use super::MIB;

pub(super) struct OsMetrics {
    system: System,
    network: Option<NetworkSampler>,
    #[cfg(windows)]
    disk_counters: Option<Option<windows_metrics::DiskCounters>>,
}

impl OsMetrics {
    pub(super) fn new() -> Self {
        Self {
            system: System::new_with_specifics(RefreshKind::nothing().with_cpu(cpu_refresh())),
            network: None,
            #[cfg(windows)]
            disk_counters: None,
        }
    }

    pub(super) fn cpu(&mut self, detailed: bool) -> CpuMetrics {
        if !detailed {
            self.system.refresh_cpu_usage();
            return CpuMetrics {
                total_usage_pct: f64::from(self.system.global_cpu_usage()),
                core_usages_pct: Vec::new(),
                clock_mhz: 0.0,
                package_temp_c: None,
                package_power_w: None,
            };
        }
        self.system.refresh_cpu_specifics(cpu_refresh());
        let cpus = self.system.cpus();
        let mut clock_sum = 0.0;
        let mut clock_count = 0;
        let core_usages_pct = cpus
            .iter()
            .map(|cpu| {
                let frequency = cpu.frequency();
                if frequency != 0 {
                    clock_sum += frequency as f64;
                    clock_count += 1;
                }
                f64::from(cpu.cpu_usage())
            })
            .collect();
        CpuMetrics {
            total_usage_pct: f64::from(self.system.global_cpu_usage()),
            core_usages_pct,
            clock_mhz: clock_sum / f64::from(clock_count.max(1)),
            package_temp_c: None,
            package_power_w: None,
        }
    }

    pub(super) fn memory(&mut self, _detailed: bool) -> MemoryMetrics {
        #[cfg(windows)]
        if let Some(memory) = windows_metrics::memory(_detailed) {
            return memory;
        }

        self.system.refresh_memory();
        MemoryMetrics {
            used_mb: self.system.used_memory() / MIB,
            total_mb: self.system.total_memory() / MIB,
            available_mb: self.system.available_memory() / MIB,
            cached_mb: 0,
            committed_mb: 0,
            swap_used_mb: self.system.used_swap() / MIB,
        }
    }

    pub(super) fn network(&mut self) -> Vec<NetworkMetrics> {
        self.network
            .get_or_insert_with(NetworkSampler::new)
            .sample()
    }

    pub(super) fn disks(&mut self) -> Vec<DiskMetrics> {
        #[cfg(windows)]
        if let Some(counters) = self
            .disk_counters
            .get_or_insert_with(windows_metrics::DiskCounters::new)
        {
            return counters.sample();
        }

        Vec::new()
    }

    pub(super) fn stop_active_sampling(&mut self) {
        self.network = None;
        #[cfg(windows)]
        {
            self.disk_counters = None;
        }
    }
}

fn cpu_refresh() -> CpuRefreshKind {
    CpuRefreshKind::nothing().with_cpu_usage().with_frequency()
}

pub(super) fn cpu_model() -> String {
    let system =
        System::new_with_specifics(RefreshKind::nothing().with_cpu(CpuRefreshKind::nothing()));
    system
        .cpus()
        .first()
        .map_or_else(String::new, |cpu| cpu.brand().trim().to_owned())
}

fn per_second(bytes: u64, elapsed: Duration) -> u64 {
    if elapsed.is_zero() {
        return 0;
    }
    (bytes as f64 / elapsed.as_secs_f64()).round() as u64
}

#[cfg(not(windows))]
struct NetworkSampler {
    networks: sysinfo::Networks,
    sampled_at: Instant,
}

#[cfg(not(windows))]
impl NetworkSampler {
    fn new() -> Self {
        Self {
            networks: sysinfo::Networks::new_with_refreshed_list(),
            sampled_at: Instant::now(),
        }
    }

    fn sample(&mut self) -> Vec<NetworkMetrics> {
        self.networks.refresh(true);
        let now = Instant::now();
        let elapsed = now.duration_since(self.sampled_at);
        self.sampled_at = now;
        let mut interfaces: Vec<_> = self
            .networks
            .iter()
            .map(|(name, data)| NetworkMetrics {
                interface_name: name.clone(),
                link_speed_mbps: 0,
                rx_bytes_per_sec: per_second(data.received(), elapsed),
                tx_bytes_per_sec: per_second(data.transmitted(), elapsed),
                is_up: true,
            })
            .collect();
        interfaces.sort_by(|a, b| a.interface_name.cmp(&b.interface_name));
        interfaces
    }
}

#[cfg(windows)]
use windows_metrics::NetworkSampler;

#[cfg(windows)]
pub(super) use windows_metrics::ForegroundGpu;

#[cfg(windows)]
mod windows_metrics {
    use super::*;
    use crate::telemetry::drivers::physical_drive_id;
    use std::{
        collections::{BTreeMap, HashMap},
        ptr, slice,
    };
    use windows::{
        Win32::{
            Foundation::ERROR_SUCCESS,
            NetworkManagement::{
                IpHelper::{
                    FreeMibTable, GetIfTable2, IF_TYPE_SOFTWARE_LOOPBACK, MIB_IF_ROW2,
                    MIB_IF_TABLE2,
                },
                Ndis::IfOperStatusUp,
            },
            System::{
                Performance::*,
                ProcessStatus::{GetPerformanceInfo, PERFORMANCE_INFORMATION},
                SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX},
            },
        },
        core::{GUID, PCWSTR, w},
    };

    pub(super) fn memory(detailed: bool) -> Option<MemoryMetrics> {
        let mut status = MEMORYSTATUSEX {
            dwLength: size_of::<MEMORYSTATUSEX>() as u32,
            ..Default::default()
        };
        unsafe { GlobalMemoryStatusEx(&mut status) }.ok()?;
        let mut performance = PERFORMANCE_INFORMATION::default();
        let performance_available = detailed
            && unsafe {
                GetPerformanceInfo(
                    &mut performance,
                    size_of::<PERFORMANCE_INFORMATION>() as u32,
                )
            }
            .is_ok();
        let in_mb = |pages: usize| {
            if performance_available {
                (pages as u64).saturating_mul(performance.PageSize as u64) / MIB
            } else {
                0
            }
        };
        Some(MemoryMetrics {
            used_mb: status.ullTotalPhys.saturating_sub(status.ullAvailPhys) / MIB,
            total_mb: status.ullTotalPhys / MIB,
            available_mb: status.ullAvailPhys / MIB,
            cached_mb: in_mb(performance.SystemCache),
            committed_mb: in_mb(performance.CommitTotal),
            // This matches sysinfo's Windows estimate of commit exceeding physical RAM.
            swap_used_mb: in_mb(
                performance
                    .CommitTotal
                    .saturating_sub(performance.PhysicalTotal),
            ),
        })
    }

    pub(super) struct NetworkSampler {
        previous: HashMap<GUID, (u64, u64, bool)>,
        sampled_at: Instant,
    }

    impl NetworkSampler {
        pub(super) fn new() -> Self {
            Self {
                previous: HashMap::new(),
                sampled_at: Instant::now(),
            }
        }

        pub(super) fn sample(&mut self) -> Vec<NetworkMetrics> {
            let mut table: *mut MIB_IF_TABLE2 = ptr::null_mut();
            if unsafe { GetIfTable2(&mut table) } != ERROR_SUCCESS || table.is_null() {
                return Vec::new();
            }
            let table = InterfaceTable(table);
            let now = Instant::now();
            let elapsed = now.duration_since(self.sampled_at);
            self.sampled_at = now;
            let rows: &[MIB_IF_ROW2] = unsafe {
                // The trailing array contains NumEntries rows in the allocation owned by table.
                slice::from_raw_parts(
                    ptr::addr_of!((*table.0).Table).cast(),
                    (*table.0).NumEntries as usize,
                )
            };
            let mut previous = HashMap::with_capacity(rows.len());
            let mut interfaces = Vec::with_capacity(rows.len());
            for row in rows {
                if row.Type == IF_TYPE_SOFTWARE_LOOPBACK {
                    continue;
                }
                let is_up = row.OperStatus == IfOperStatusUp;
                let mut interface_name = crate::telemetry::wide_string(&row.Alias);
                if interface_name.is_empty() {
                    interface_name = crate::telemetry::wide_string(&row.Description);
                }
                let (rx_bytes_per_sec, tx_bytes_per_sec) =
                    match self.previous.get(&row.InterfaceGuid) {
                        Some(&(rx, tx, true)) if is_up => (
                            per_second(row.InOctets.saturating_sub(rx), elapsed),
                            per_second(row.OutOctets.saturating_sub(tx), elapsed),
                        ),
                        _ => (0, 0),
                    };
                previous.insert(row.InterfaceGuid, (row.InOctets, row.OutOctets, is_up));
                let link_speed_mbps = [row.ReceiveLinkSpeed, row.TransmitLinkSpeed]
                    .into_iter()
                    .filter(|speed| *speed != u64::MAX)
                    .max()
                    .unwrap_or_default()
                    / 1_000_000;
                interfaces.push(NetworkMetrics {
                    interface_name,
                    link_speed_mbps,
                    rx_bytes_per_sec,
                    tx_bytes_per_sec,
                    is_up,
                });
            }
            self.previous = previous;
            interfaces.sort_by(|a, b| a.interface_name.cmp(&b.interface_name));
            interfaces
        }
    }

    struct InterfaceTable(*mut MIB_IF_TABLE2);

    impl Drop for InterfaceTable {
        fn drop(&mut self) {
            unsafe { FreeMibTable(self.0.cast()) };
        }
    }

    pub(super) struct DiskCounters {
        query: PDH_HQUERY,
        counters: [PDH_HCOUNTER; 3],
        buffer: Vec<PDH_FMT_COUNTERVALUE_ITEM_W>,
    }

    // PDH serializes query access internally. The sampler owns all handles and uses them
    // through an exclusive borrow, including when the Tokio worker moves between threads.
    unsafe impl Send for DiskCounters {}

    impl DiskCounters {
        pub(super) fn new() -> Option<Self> {
            let mut query = PDH_HQUERY::default();
            if unsafe { PdhOpenQueryW(PCWSTR::null(), 0, &mut query) } != 0 {
                return None;
            }
            let mut sampler = Self {
                query,
                counters: [PDH_HCOUNTER::default(); 3],
                buffer: Vec::new(),
            };
            let paths = [
                w!(r"\PhysicalDisk(*)\Disk Read Bytes/sec"),
                w!(r"\PhysicalDisk(*)\Disk Write Bytes/sec"),
                w!(r"\PhysicalDisk(*)\% Disk Time"),
            ];
            for (counter, path) in sampler.counters.iter_mut().zip(paths) {
                if unsafe { PdhAddEnglishCounterW(query, path, 0, counter) } != 0 {
                    *counter = PDH_HCOUNTER::default();
                }
            }
            if sampler.counters.iter().all(PDH_HCOUNTER::is_invalid) {
                return None;
            }
            unsafe { PdhCollectQueryData(query) };
            Some(sampler)
        }

        pub(super) fn sample(&mut self) -> Vec<DiskMetrics> {
            if unsafe { PdhCollectQueryData(self.query) } != 0 {
                return Vec::new();
            }
            let mut disks = BTreeMap::new();
            for (index, counter) in self.counters.into_iter().enumerate() {
                if counter.is_invalid() {
                    continue;
                }
                for item in counter_values(&mut self.buffer, counter) {
                    if !matches!(
                        item.FmtValue.CStatus,
                        PDH_CSTATUS_VALID_DATA | PDH_CSTATUS_NEW_DATA
                    ) || item.szName.is_null()
                    {
                        continue;
                    }
                    let value = unsafe { item.FmtValue.Anonymous.doubleValue };
                    if !value.is_finite() {
                        continue;
                    }
                    let Ok(name) = (unsafe { item.szName.to_string() }) else {
                        continue;
                    };
                    let mut parts = name.split_whitespace();
                    let Some(disk_index) = parts.next().and_then(|part| part.parse::<u32>().ok())
                    else {
                        continue;
                    };
                    let disk = disks.entry(disk_index).or_insert_with(|| DiskMetrics {
                        id: physical_drive_id(disk_index),
                        mount_points: parts
                            .filter(|part| {
                                matches!(part.as_bytes(), [letter, b':'] if letter.is_ascii_alphabetic())
                            })
                            .map(|part| format!("{}\\", part.to_ascii_uppercase()))
                            .collect(),
                        read_bytes_per_sec: 0,
                        write_bytes_per_sec: 0,
                        active_time_pct: 0.0,
                        temp_c: None,
                    });
                    match index {
                        0 => disk.read_bytes_per_sec = value.round() as u64,
                        1 => disk.write_bytes_per_sec = value.round() as u64,
                        _ => disk.active_time_pct = value.clamp(0.0, 100.0),
                    }
                }
            }
            disks.into_values().collect()
        }
    }

    impl Drop for DiskCounters {
        fn drop(&mut self) {
            unsafe { PdhCloseQuery(self.query) };
        }
    }

    pub(crate) struct ForegroundGpu {
        query: PDH_HQUERY,
        counter: PDH_HCOUNTER,
        buffer: Vec<PDH_FMT_COUNTERVALUE_ITEM_W>,
    }

    // Like DiskCounters, the supervisor exclusively owns these PDH handles and buffer.
    unsafe impl Send for ForegroundGpu {}

    impl ForegroundGpu {
        pub(crate) fn new() -> Option<Self> {
            let mut query = PDH_HQUERY::default();
            if unsafe { PdhOpenQueryW(PCWSTR::null(), 0, &mut query) } != 0 {
                return None;
            }
            let mut gpu = Self {
                query,
                counter: PDH_HCOUNTER::default(),
                buffer: Vec::new(),
            };
            let path = w!(r"\GPU Engine(*)\Utilization Percentage");
            if unsafe { PdhAddEnglishCounterW(query, path, 0, &mut gpu.counter) } != 0 {
                return None;
            }
            Some(gpu)
        }

        pub(crate) fn is_rendering(&mut self, pid: u32) -> bool {
            if unsafe { PdhCollectQueryData(self.query) } != 0 {
                return false;
            }
            let prefix = format!("pid_{pid}_").encode_utf16().collect::<Vec<_>>();
            let suffix = w!("engtype_3D");
            let suffix = unsafe { suffix.as_wide() };
            counter_values(&mut self.buffer, self.counter)
                .iter()
                .any(|item| {
                    if !matches!(
                        item.FmtValue.CStatus,
                        PDH_CSTATUS_VALID_DATA | PDH_CSTATUS_NEW_DATA
                    ) || item.szName.is_null()
                    {
                        return false;
                    }
                    let name = unsafe { item.szName.as_wide() };
                    let value = unsafe { item.FmtValue.Anonymous.doubleValue };
                    name.starts_with(&prefix) && name.ends_with(suffix) && value >= 5.0
                })
        }
    }

    impl Drop for ForegroundGpu {
        fn drop(&mut self) {
            unsafe { PdhCloseQuery(self.query) };
        }
    }

    fn counter_values(
        buffer: &mut Vec<PDH_FMT_COUNTERVALUE_ITEM_W>,
        counter: PDH_HCOUNTER,
    ) -> &[PDH_FMT_COUNTERVALUE_ITEM_W] {
        let item_size = size_of::<PDH_FMT_COUNTERVALUE_ITEM_W>();
        for _ in 0..2 {
            let mut bytes = (buffer.len() * item_size) as u32;
            let mut count = 0;
            let output = (!buffer.is_empty()).then(|| buffer.as_mut_ptr());
            let status = unsafe {
                PdhGetFormattedCounterArrayW(
                    counter,
                    PDH_FMT_DOUBLE,
                    &mut bytes,
                    &mut count,
                    output,
                )
            };
            if status == 0 {
                return buffer.get(..count as usize).unwrap_or_default();
            }
            if status != PDH_MORE_DATA {
                break;
            }
            buffer.resize((bytes as usize).div_ceil(item_size), Default::default());
        }
        &[]
    }
}
