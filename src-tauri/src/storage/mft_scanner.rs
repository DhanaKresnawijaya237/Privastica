use std::path::Path;
use std::sync::atomic::AtomicBool;

use super::{ScanProgress, StorageIndex, walk_scanner::VolumeInfo};

#[cfg(windows)]
pub(super) fn raw_volume(root: &Path) -> Result<ntfs_reader::Volume, String> {
    let raw_path = format!(r"\\.\{}", root.to_string_lossy().trim_end_matches('\\'));
    ntfs_reader::Volume::new(raw_path).map_err(|err| err.to_string())
}

#[cfg(windows)]
pub(super) fn scan(
    root: &Path,
    volume: &VolumeInfo,
    cancel: &AtomicBool,
    progress: &ScanProgress,
) -> Result<StorageIndex, String> {
    use std::collections::HashMap;
    use std::io::Read;

    use ntfs_reader::{Journal, JournalOptions, MftScan, NtfsAttributeType};
    use rayon::prelude::*;
    use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

    use super::arena::{MftLookup, NONE, RECORD_MASK};
    use super::check_cancel;
    use crate::contracts::ScanMethod;

    if volume.identity.id & u128::from(RECORD_MASK) != 5 {
        return Err("The raw NTFS volume does not match the drive root.".into());
    }
    let raw = raw_volume(root)?;
    let cursor = match Journal::new(raw.clone(), JournalOptions::default()) {
        Ok(journal) => Some(journal.position()),
        Err(err) => {
            eprintln!(
                "Cannot checkpoint the NTFS journal for {}: {err}",
                root.display()
            );
            None
        }
    };
    let cluster = raw.cluster_size();
    let record_size = raw.file_record_size() as usize;
    let mut scan = MftScan::new(raw).map_err(|err| err.to_string())?;
    if scan.record_count() > u64::from(u32::MAX) {
        return Err("This volume exceeds the supported MFT record range.".into());
    }
    let mut index = StorageIndex::new(root, volume.total_bytes, volume.identity);
    let mut lookup = MftLookup::default();
    lookup.cursor = cursor;
    lookup
        .mft_to_node
        .resize(scan.record_count() as usize, NONE);
    let mut parent_refs = vec![0];
    let mut extensions = HashMap::<u64, u64>::new();
    let mut stream = None;
    let mut packed = Vec::new();
    let mut allocations = Vec::new();
    let (mut files, mut bytes) = (0, 0u64);
    while let Some(chunk) = scan.next_chunk().map_err(|err| err.to_string())? {
        check_cancel(cancel)?;
        if stream.is_none() {
            let root_record = chunk
                .record(5)
                .filter(|file| file.is_used() && file.is_directory())
                .ok_or("The NTFS root record is unavailable.")?;
            lookup.insert(0, root_record.reference());
            index.modified_unix[0] = root_record
                .standard_information()
                .map_or(0, |info| unix_seconds(info.modified().unix_timestamp()));
            stream = Some(
                chunk
                    .record(0)
                    .ok_or("The NTFS MFT record is unavailable.")?
                    .open_stream(None)
                    .map_err(|err| err.to_string())?,
            );
        }
        let records = chunk.records();
        packed.resize((records.end - records.start) as usize * record_size, 0);
        stream
            .as_mut()
            .unwrap()
            .read_exact(&mut packed)
            .map_err(|err| format!("Cannot read NTFS allocation headers: {err}"))?;
        // ntfs-reader 0.6 exposes logical sizes, and its stream layout rejects compressed runs.
        // Read the same MFT window in bulk to use the physical allocation fields in $DATA.
        packed
            .par_chunks_mut(record_size)
            .map(allocation)
            .collect_into_vec(&mut allocations);
        for decoded in allocations.iter().flatten() {
            if decoded.base != 0 && decoded.bytes != 0 {
                let size = extensions.entry(decoded.base).or_default();
                *size = size.saturating_add(decoded.bytes);
            }
        }
        for file in chunk.files() {
            if file.number() == 5 {
                continue;
            }
            let Some(name) = file.best_name().filter(|name| !name.is_dos_alias()) else {
                continue;
            };
            let info = file.standard_information();
            let attributes = info.as_ref().map_or(0, |info| info.file_attributes());
            let is_dir = file.is_directory();
            if name.is_reparse_point() || attributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
                // WOF files redirect data reads, but own an allocated stream on this volume.
                let wof = !is_dir
                    && file.attributes().any(|attr| {
                        attr.attribute_type() == Some(NtfsAttributeType::ReparsePoint)
                            && attr
                                .resident()
                                .is_some_and(|value| value.starts_with(&[0x17, 0, 0, 0x80]))
                    });
                if !wof {
                    continue;
                }
            }
            let modified = info.map_or(0, |info| unix_seconds(info.modified().unix_timestamp()));
            let size = if is_dir {
                0
            } else if let Some(data) = allocations[(file.number() - records.start) as usize]
                .as_ref()
                .filter(|data| data.sequence == (file.reference() >> 48) as u16 && data.base == 0)
            {
                data.bytes
            } else {
                logical_bytes(&file, cluster)
            };
            let node = index.add(NONE, &name.to_string(), is_dir, size, modified)?;
            parent_refs.push(name.parent_reference());
            lookup.insert(node, file.reference());
            if !is_dir {
                bytes = bytes.saturating_add(size);
                files += 1;
            }
        }
        progress.update(ScanMethod::Mft, files, bytes);
    }
    if !lookup.has_reference(0) {
        return Err("The NTFS root record is unavailable.".into());
    }
    for (reference, bytes) in extensions {
        if let Some(node) = lookup.slot(reference)
            && !index.is_dir(node)
        {
            index.sizes[node as usize] = index.sizes[node as usize].saturating_add(bytes);
        }
    }
    link_parents(&mut index, &lookup, &parent_refs);
    index.mft = Some(lookup);
    Ok(index)
}

#[cfg(windows)]
fn logical_bytes(file: &ntfs_reader::NtfsFile<'_>, cluster: u64) -> u64 {
    use ntfs_reader::{ExtentLocation, NtfsAttributeType};
    file.attributes()
        .filter(|attr| attr.attribute_type() == Some(NtfsAttributeType::Data))
        .filter_map(|attr| {
            let size = attr.value_size()?;
            if attr.is_resident() {
                return Some(size);
            }
            let name = attr.name();
            let physical = file.open_stream(name.as_deref()).ok().map(|stream| {
                stream
                    .extents()
                    .iter()
                    .filter(|extent| {
                        matches!(
                            extent.location,
                            ExtentLocation::Volume { .. } | ExtentLocation::Resident
                        )
                    })
                    .fold(0u64, |sum, extent| sum.saturating_add(extent.length))
            });
            Some(physical.unwrap_or_else(|| size.div_ceil(cluster).saturating_mul(cluster)))
        })
        .fold(0u64, u64::saturating_add)
}

#[cfg(any(windows, test))]
pub(super) fn link_parents(
    index: &mut StorageIndex,
    lookup: &super::arena::MftLookup,
    parent_refs: &[u64],
) {
    for (node, reference) in parent_refs.iter().copied().enumerate().skip(1) {
        if let Some(parent) = lookup.slot(reference)
            && index.is_dir(parent)
            && parent as usize != node
        {
            index.parents[node] = parent;
        }
    }
}

#[cfg(any(windows, test))]
pub(super) fn unix_seconds(seconds: i64) -> u32 {
    seconds.clamp(0, i64::from(u32::MAX)) as u32
}

#[cfg(any(windows, test))]
pub(super) fn le16(data: &[u8], offset: usize) -> Option<u16> {
    Some(u16::from_le_bytes(
        data.get(offset..offset + 2)?.try_into().ok()?,
    ))
}

#[cfg(any(windows, test))]
pub(super) fn le32(data: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_le_bytes(
        data.get(offset..offset + 4)?.try_into().ok()?,
    ))
}

#[cfg(any(windows, test))]
pub(super) fn le64(data: &[u8], offset: usize) -> Option<u64> {
    Some(u64::from_le_bytes(
        data.get(offset..offset + 8)?.try_into().ok()?,
    ))
}

#[cfg(any(windows, test))]
pub(super) fn fixup(record: &mut [u8]) -> Option<()> {
    if !record.starts_with(b"FILE") {
        return None;
    }
    let usa = le16(record, 4)? as usize;
    let sectors = (le16(record, 6)? as usize).checked_sub(1)?;
    if sectors == 0 || record.len() % sectors != 0 || record.len() / sectors < 512 {
        return None;
    }
    let marker = le16(record, usa)?;
    let stride = record.len() / sectors;
    for sector in 1..=sectors {
        let tail = stride * sector - 2;
        let replacement = le16(record, usa + sector * 2)?;
        let current = le16(record, tail)?;
        if current != marker && current != replacement {
            return None;
        }
        record[tail..tail + 2].copy_from_slice(&replacement.to_le_bytes());
    }
    Some(())
}

#[cfg(any(windows, test))]
pub(super) fn attributes(record: &[u8]) -> Option<impl Iterator<Item = (u32, &[u8])>> {
    let used = le32(record, 24)? as usize;
    let start = le16(record, 20)? as usize;
    let mut remaining = record.get(start..used)?;
    Some(std::iter::from_fn(move || {
        let kind = le32(remaining, 0)?;
        if kind == u32::MAX {
            return None;
        }
        let len = le32(remaining, 4)? as usize;
        if len < 24 || len % 8 != 0 {
            return None;
        }
        let (attr, next) = remaining.split_at_checked(len)?;
        remaining = next;
        Some((kind, attr))
    }))
}

#[cfg(any(windows, test))]
pub(super) fn resident(attr: &[u8]) -> Option<&[u8]> {
    if *attr.get(8)? != 0 {
        return None;
    }
    let len = le32(attr, 16)? as usize;
    let start = le16(attr, 20)? as usize;
    attr.get(start..start.checked_add(len)?)
}

#[cfg(any(windows, test))]
pub(super) fn data_bytes(attr: &[u8]) -> Option<u64> {
    if *attr.get(8)? == 0 {
        return Some(resident(attr)?.len() as u64);
    }
    if le64(attr, 16)? != 0 {
        return Some(0);
    }
    // Sparse and compressed streams include the physical byte count after initialized_size.
    let flags = le16(attr, 12)?;
    le64(attr, if flags & 0x80ff != 0 { 64 } else { 40 })
}

#[cfg(any(windows, test))]
struct Allocation {
    sequence: u16,
    base: u64,
    bytes: u64,
}

#[cfg(any(windows, test))]
fn allocation(record: &mut [u8]) -> Option<Allocation> {
    if le16(record, 22)? & 1 == 0 {
        return None;
    }
    fixup(record)?;
    let mut bytes = 0u64;
    for (kind, attr) in attributes(record)? {
        if kind == 0x80 {
            bytes = bytes.saturating_add(data_bytes(attr)?);
        }
    }
    Some(Allocation {
        sequence: le16(record, 16)?,
        base: le64(record, 32)?,
        bytes,
    })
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::arena::{MftLookup, NONE};
    use crate::storage::tests::IDENTITY;

    #[test]
    fn ignores_unreachable_records_and_reused_parent_records() {
        let root_reference = 5 | (1 << 48);
        let mut index = StorageIndex::new(Path::new("C:\\"), 100, IDENTITY);
        let mut lookup = MftLookup::default();
        lookup.insert(0, root_reference);
        let mut parents = vec![0];
        for (reference, parent, name, is_dir) in [
            (11, root_reference, "live", true),
            (12, 11, "child.txt", false),
            (13, 14, "cycle a", true),
            (14, 13, "cycle b", true),
            (15, 21, "orphan", false),
            (16, 11 | (1 << 48), "stale", false),
        ] {
            let node = index
                .add(NONE, name, is_dir, u64::from(!is_dir), 0)
                .unwrap();
            lookup.insert(node, reference);
            parents.push(parent);
        }
        link_parents(&mut index, &lookup, &parents);
        index.finish(&AtomicBool::new(false)).unwrap();
        let names: Vec<_> = (0..index.len() as u32)
            .filter(|&node| index.live(node))
            .map(|node| index.name(node))
            .collect();
        assert_eq!(names, ["C:\\", "live", "child.txt"]);
    }

    #[test]
    fn reads_physical_sizes_from_sparse_and_compressed_headers() {
        let mut attr = [0u8; 80];
        attr[8] = 1;
        attr[40..48].copy_from_slice(&24_576u64.to_le_bytes());
        attr[48..56].copy_from_slice(&21_000u64.to_le_bytes());
        attr[64..72].copy_from_slice(&4_096u64.to_le_bytes());
        assert_eq!(data_bytes(&attr), Some(24_576));
        for flags in [0x8000u16, 1u16] {
            attr[12..14].copy_from_slice(&flags.to_le_bytes());
            assert_eq!(data_bytes(&attr), Some(4_096));
            assert_eq!(data_bytes(&attr[..64]), None);
        }
        attr[16] = 1;
        assert_eq!(data_bytes(&attr), Some(0));
    }
}
