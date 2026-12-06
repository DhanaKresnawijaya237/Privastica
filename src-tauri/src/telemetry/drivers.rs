use crate::contracts::{DriveInfo, DriverInfo, MemoryModule, SmartStatus};

#[derive(Default)]
pub(super) struct Inventory {
    pub memory_modules: Vec<MemoryModule>,
    pub drives: Vec<DriveInfo>,
    pub drivers: Vec<DriverInfo>,
}

pub(super) fn inventory() -> Inventory {
    #[cfg(windows)]
    if let Ok(connection) = wmi::WMIConnection::new() {
        return Inventory {
            memory_modules: windows_inventory::memory_modules(&connection),
            drives: windows_inventory::drives(&connection),
            drivers: windows_inventory::drivers(&connection),
        };
    }
    Inventory {
        drives: fallback_drives(),
        ..Default::default()
    }
}

fn fallback_drives() -> Vec<DriveInfo> {
    sysinfo::Disks::new_with_refreshed_list()
        .list()
        .iter()
        .map(|disk| {
            let mount_point = disk.mount_point().to_string_lossy().into_owned();
            DriveInfo {
                id: mount_point.clone(),
                model: disk.name().to_string_lossy().into_owned(),
                mount_point,
                file_system: disk.file_system().to_string_lossy().into_owned(),
                total_bytes: disk.total_space(),
                free_bytes: disk.available_space(),
                smart_health_pct: None,
                smart_status: SmartStatus::Unknown,
            }
        })
        .collect()
}

#[cfg(windows)]
pub(super) fn physical_drive_id(index: u32) -> String {
    format!("PhysicalDrive{index}")
}

#[cfg(any(windows, test))]
fn driver_date(value: &str) -> Option<String> {
    let date = value.get(..8)?;
    if !date.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let year = date[..4].parse::<u32>().ok()?;
    let month = date[4..6].parse::<u32>().ok()?;
    let day = date[6..8].parse::<u32>().ok()?;
    let days_in_month = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400)) => {
            29
        }
        2 => 28,
        _ => return None,
    };
    (year > 0 && (1..=days_in_month).contains(&day))
        .then(|| format!("{year:04}-{month:02}-{day:02}"))
}

#[cfg(windows)]
mod windows_inventory {
    use super::*;
    use serde::{Deserialize, de::DeserializeOwned};
    use std::collections::{BTreeMap, BTreeSet, HashMap};
    use wmi::WMIConnection;

    fn rows<T: DeserializeOwned>(connection: &WMIConnection, wql: &str) -> Vec<T> {
        connection.raw_query(wql).unwrap_or_default()
    }

    fn nonempty(value: Option<String>) -> Option<String> {
        value
            .map(|text| text.trim().to_owned())
            .filter(|text| !text.is_empty())
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "PascalCase")]
    struct SignedDriver {
        device_name: Option<String>,
        device_class: Option<String>,
        driver_version: Option<String>,
        driver_date: Option<String>,
        driver_provider_name: Option<String>,
    }

    pub(super) fn drivers(connection: &WMIConnection) -> Vec<DriverInfo> {
        let mut signed = BTreeMap::new();
        for row in rows::<SignedDriver>(
            connection,
            "SELECT DeviceName, DeviceClass, DriverVersion, DriverDate, DriverProviderName \
             FROM Win32_PnPSignedDriver WHERE IsSigned = TRUE",
        ) {
            let driver = (|| {
                Some(DriverInfo {
                    device_name: nonempty(row.device_name)?,
                    device_class: nonempty(row.device_class)?,
                    version: nonempty(row.driver_version)?,
                    date: driver_date(&nonempty(row.driver_date)?)?,
                    provider: nonempty(row.driver_provider_name)?,
                })
            })();
            if let Some(driver) = driver {
                let key = (
                    driver.device_class.to_lowercase(),
                    driver.device_name.to_lowercase(),
                    driver.version.clone(),
                    driver.date.clone(),
                    driver.provider.to_lowercase(),
                );
                signed.entry(key).or_insert(driver);
            }
        }
        signed.into_values().collect()
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "PascalCase")]
    struct PhysicalMemory {
        device_locator: Option<String>,
        capacity: Option<u64>,
        configured_clock_speed: Option<u32>,
        speed: Option<u32>,
        manufacturer: Option<String>,
    }

    pub(super) fn memory_modules(connection: &WMIConnection) -> Vec<MemoryModule> {
        let mut modules: Vec<_> = rows::<PhysicalMemory>(
            connection,
            "SELECT DeviceLocator, Capacity, ConfiguredClockSpeed, Speed, Manufacturer \
             FROM Win32_PhysicalMemory",
        )
        .into_iter()
        .filter_map(|memory| {
            Some(MemoryModule {
                slot: nonempty(memory.device_locator)?,
                capacity_mb: memory.capacity? / super::super::MIB,
                speed_mhz: memory
                    .configured_clock_speed
                    .filter(|speed| *speed != 0)
                    .or(memory.speed)
                    .unwrap_or_default(),
                manufacturer: nonempty(memory.manufacturer).unwrap_or_default(),
            })
        })
        .collect();
        modules.sort_by(|a, b| a.slot.cmp(&b.slot));
        modules
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "PascalCase")]
    struct PhysicalDisk {
        index: Option<u32>,
        model: Option<String>,
        size: Option<u64>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "PascalCase")]
    struct Partition {
        #[serde(rename = "DeviceID")]
        device_id: String,
        disk_index: u32,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "PascalCase")]
    struct LogicalDisk {
        #[serde(rename = "DeviceID")]
        device_id: String,
        file_system: Option<String>,
        size: Option<u64>,
        free_space: Option<u64>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "PascalCase")]
    struct DiskAssociation {
        antecedent: String,
        dependent: String,
    }

    fn reference_id(reference: &str) -> Option<&str> {
        reference.rsplit_once("DeviceID=\"")?.1.strip_suffix('"')
    }

    pub(super) fn drives(connection: &WMIConnection) -> Vec<DriveInfo> {
        let physical =
            rows::<PhysicalDisk>(connection, "SELECT Index, Model, Size FROM Win32_DiskDrive");
        let partitions: HashMap<_, _> = rows::<Partition>(
            connection,
            "SELECT DeviceID, DiskIndex FROM Win32_DiskPartition",
        )
        .into_iter()
        .map(|row| (row.device_id, row.disk_index))
        .collect();
        let volumes: BTreeMap<_, _> = rows::<LogicalDisk>(
            connection,
            "SELECT DeviceID, FileSystem, Size, FreeSpace FROM Win32_LogicalDisk",
        )
        .into_iter()
        .map(|row| (row.device_id.clone(), row))
        .collect();
        let mut volume_ids_by_disk: HashMap<u32, BTreeSet<String>> = HashMap::new();
        for association in rows::<DiskAssociation>(
            connection,
            "SELECT Antecedent, Dependent FROM Win32_LogicalDiskToPartition",
        ) {
            if let Some((index, volume_id)) = reference_id(&association.antecedent)
                .and_then(|partition| partitions.get(partition))
                .zip(reference_id(&association.dependent))
            {
                volume_ids_by_disk
                    .entry(*index)
                    .or_default()
                    .insert(volume_id.to_owned());
            }
        }

        let mut drives = Vec::new();
        let mut mapped_volumes = BTreeSet::new();
        for disk in physical {
            let Some(index) = disk.index else { continue };
            let id = physical_drive_id(index);
            let model = nonempty(disk.model).unwrap_or_else(|| id.clone());
            let start = drives.len();
            for volume_id in volume_ids_by_disk.get(&index).into_iter().flatten() {
                if let Some(volume) = volumes.get(volume_id) {
                    mapped_volumes.insert(volume_id.as_str());
                    drives.push(volume_info(volume, &id, &model));
                }
            }
            if start == drives.len() {
                drives.push(DriveInfo {
                    id,
                    model,
                    mount_point: String::new(),
                    file_system: String::new(),
                    total_bytes: disk.size.unwrap_or_default(),
                    free_bytes: 0,
                    smart_health_pct: None,
                    smart_status: SmartStatus::Unknown,
                });
            }
        }

        for (volume_id, volume) in &volumes {
            if !mapped_volumes.contains(volume_id.as_str()) {
                drives.push(volume_info(volume, volume_id, volume_id));
            }
        }
        if drives.is_empty() {
            return fallback_drives();
        }
        drives.sort_by(|a, b| a.mount_point.cmp(&b.mount_point).then(a.id.cmp(&b.id)));
        drives
    }

    fn volume_info(volume: &LogicalDisk, id: &str, model: &str) -> DriveInfo {
        DriveInfo {
            id: id.to_owned(),
            model: model.to_owned(),
            mount_point: format!("{}\\", volume.device_id),
            file_system: volume.file_system.clone().unwrap_or_default(),
            total_bytes: volume.size.unwrap_or_default(),
            free_bytes: volume.free_space.unwrap_or_default(),
            smart_health_pct: None,
            smart_status: SmartStatus::Unknown,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_cim_date_and_rejects_unknown_dates() {
        assert_eq!(
            driver_date("20240229000000.000000+000").as_deref(),
            Some("2024-02-29")
        );
        assert_eq!(driver_date("20230229000000.000000+000"), None);
        assert_eq!(driver_date("********000000.000000+000"), None);
        assert_eq!(driver_date(""), None);
    }
}
