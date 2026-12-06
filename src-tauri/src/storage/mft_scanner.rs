use std::path::Path;
use std::sync::atomic::AtomicBool;

use super::{ScanProgress, StorageIndex, walk_scanner::VolumeInfo};

#[cfg(any(windows, test))]
use super::{FileIdentity, check_cancel};
#[cfg(any(windows, test))]
use std::collections::HashMap;

#[cfg(any(windows, test))]
struct Record {
    reference: u64,
    parent: u64,
    name: String,
    is_dir: bool,
    bytes: u64,
}

#[cfg(windows)]
pub(super) fn scan(
    root: &Path,
    volume: &VolumeInfo,
    cancel: &AtomicBool,
    progress: &ScanProgress,
) -> Result<StorageIndex, String> {
    use ntfs_reader::{ExtentLocation, Mft, NtfsAttributeType, Volume};
    use windows::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_COMPRESSED, FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_SPARSE_FILE,
    };

    use super::walk_scanner::{ALL_SHARE, open_path, verify};
    use crate::contracts::ScanMethod;

    let root_file = open_path(root, ALL_SHARE).map_err(|err| err.to_string())?;
    let (identity, _) = verify(&root_file, true).map_err(|err| err.to_string())?;
    if identity != volume.identity {
        return Err("The drive changed during the scan.".into());
    }
    let raw_path = format!(r"\\.\{}", root.to_string_lossy().trim_end_matches('\\'));
    let raw = Volume::new(&raw_path).map_err(|err| err.to_string())?;
    let cluster_size = raw.cluster_size();
    let mft = Mft::new(raw).map_err(|err| err.to_string())?;
    check_cancel(cancel)?;
    let root_record = mft
        .record(5)
        .filter(|record| record.is_used() && record.is_directory())
        .ok_or("The NTFS root record is unavailable.")?;
    let root_reference = root_record.reference();
    if u128::from(root_reference) != identity.id {
        return Err("The raw NTFS volume does not match the drive root.".into());
    }

    let mut records = Vec::new();
    let mut seen = HashMap::new();
    let mut bytes = 0u64;
    let mut files = 0u64;
    for (position, file) in mft.files().enumerate() {
        if position % 256 == 0 {
            check_cancel(cancel)?;
            progress.update(ScanMethod::Mft, files, bytes);
        }
        if file.number() == 5 || seen.contains_key(&file.number()) {
            continue;
        }
        let Some(name) = file.best_name().filter(|name| !name.is_dos_alias()) else {
            continue;
        };
        let attributes = file
            .standard_information()
            .map_or(0, |info| info.file_attributes());
        if name.is_reparse_point() || attributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
            continue;
        }
        let is_dir = file.is_directory();
        let sparse = attributes & FILE_ATTRIBUTE_SPARSE_FILE.0 != 0;
        let compressed = attributes & FILE_ATTRIBUTE_COMPRESSED.0 != 0;
        let size = if is_dir {
            0
        } else if sparse || compressed {
            allocated_by_id(&root_file, file.reference()).unwrap_or_else(|| {
                file.open_stream(None).map_or(0, |stream| {
                    stream
                        .extents()
                        .iter()
                        .filter(|extent| {
                            matches!(
                                extent.location,
                                ExtentLocation::Volume { .. } | ExtentLocation::Resident
                            )
                        })
                        .fold(0u64, |total, extent| total.saturating_add(extent.length))
                })
            })
        } else {
            file.attributes()
                .filter(|attribute| attribute.attribute_type() == Some(NtfsAttributeType::Data))
                .filter_map(|attribute| {
                    let size = attribute.value_size()?;
                    Some(if attribute.is_resident() {
                        size
                    } else {
                        size.div_ceil(cluster_size).saturating_mul(cluster_size)
                    })
                })
                .fold(0u64, u64::saturating_add)
        };
        if !is_dir {
            bytes = bytes.saturating_add(size);
            files += 1;
        }
        seen.insert(file.number(), records.len());
        records.push(Record {
            reference: file.reference(),
            parent: name.parent_reference(),
            name: name.to_string(),
            is_dir,
            bytes: size,
        });
    }
    drop(mft);
    progress.update(ScanMethod::Mft, files, bytes);
    build(root, volume, root_reference, records, &seen, cancel)
}

#[cfg(windows)]
fn allocated_by_id(volume: &std::fs::File, reference: u64) -> Option<u64> {
    use std::os::windows::io::{AsRawHandle, FromRawHandle};

    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::{
        FILE_COMPRESSION_INFO, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_ID_DESCRIPTOR, FILE_ID_DESCRIPTOR_0, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE,
        FILE_SHARE_READ, FILE_SHARE_WRITE, FileCompressionInfo, FileIdType,
        GetFileInformationByHandleEx, OpenFileById,
    };

    let descriptor = FILE_ID_DESCRIPTOR {
        dwSize: size_of::<FILE_ID_DESCRIPTOR>() as u32,
        Type: FileIdType,
        Anonymous: FILE_ID_DESCRIPTOR_0 {
            FileId: reference as i64,
        },
    };
    let handle = unsafe {
        OpenFileById(
            HANDLE(volume.as_raw_handle()),
            &descriptor,
            FILE_READ_ATTRIBUTES.0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            None,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
        )
    }
    .ok()?;
    let file = unsafe { std::fs::File::from_raw_handle(handle.0) };
    let mut info = FILE_COMPRESSION_INFO::default();
    unsafe {
        GetFileInformationByHandleEx(
            HANDLE(file.as_raw_handle()),
            FileCompressionInfo,
            (&mut info as *mut FILE_COMPRESSION_INFO).cast(),
            size_of::<FILE_COMPRESSION_INFO>() as u32,
        )
    }
    .ok()?;
    u64::try_from(info.CompressedFileSize).ok()
}

#[cfg(any(windows, test))]
fn build(
    root: &Path,
    volume: &VolumeInfo,
    root_reference: u64,
    mut records: Vec<Record>,
    seen: &HashMap<u64, usize>,
    cancel: &AtomicBool,
) -> Result<StorageIndex, String> {
    const RECORD_MASK: u64 = (1 << 48) - 1;
    let mut links = vec![(None, None); records.len()];
    let mut first_at_root = None;
    for (position, record) in records.iter().enumerate().rev() {
        if position % 4096 == 0 {
            check_cancel(cancel)?;
        }
        if record.parent == root_reference {
            links[position].1 = first_at_root.replace(position);
        } else if let Some(&parent) = seen.get(&(record.parent & RECORD_MASK))
            && records[parent].is_dir
            && records[parent].reference == record.parent
        {
            links[position].1 = links[parent].0.replace(position);
        }
    }
    let mut index = StorageIndex::new(root, volume.total_bytes, volume.identity);
    let mut todo = Vec::new();
    if let Some(first) = first_at_root {
        todo.push((first, 0));
    }
    // Each record has one parent. Cycles, orphans and children of skipped reparse points
    // cannot be reached from the root.
    while let Some((position, parent)) = todo.pop() {
        if index.nodes.len() % 4096 == 0 {
            check_cancel(cancel)?;
        }
        let record = &mut records[position];
        let id = index.add(
            parent,
            std::mem::take(&mut record.name),
            record.is_dir,
            record.bytes,
            FileIdentity {
                volume: volume.identity.volume,
                id: u128::from(record.reference),
            },
        );
        let (first, next) = links[position];
        if let Some(next) = next {
            todo.push((next, parent));
        }
        if let Some(first) = first {
            todo.push((first, id));
        }
    }
    Ok(index)
}

#[cfg(not(windows))]
pub(super) fn scan(
    _: &Path,
    _: &VolumeInfo,
    _: &AtomicBool,
    _: &ScanProgress,
) -> Result<StorageIndex, String> {
    Err("MFT scanning is available on Windows.".into())
}
