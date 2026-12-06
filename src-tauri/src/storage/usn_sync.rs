use std::collections::{HashMap, HashSet};

use super::StorageIndex;
use super::arena::{NONE, RECORD_MASK};

#[derive(Debug)]
struct Entry {
    parent: u64,
    name: String,
    is_dir: bool,
    bytes: u64,
    modified: u32,
}

fn patch(index: &mut StorageIndex, changes: HashMap<u64, Option<Entry>>) -> Result<(), String> {
    let lookup = index.mft.as_ref().ok_or("The NTFS index is unavailable.")?;
    let existing = |reference| lookup.slot(reference).filter(|&node| index.live(node));
    let mut nodes = HashMap::with_capacity(changes.len());
    let mut added = 0;
    let mut name_bytes = 0usize;
    for (&reference, entry) in &changes {
        let record = reference & RECORD_MASK;
        if record == 5 {
            continue;
        }
        if let Some(entry) = entry {
            if record >= u64::from(u32::MAX) || entry.name.len() > u16::MAX as usize {
                return Err("A journal record exceeds the index limits.".into());
            }
            let node = match existing(reference) {
                Some(node) if index.is_dir(node) == entry.is_dir => node,
                Some(_) => return Err("An NTFS record changed type.".into()),
                None => {
                    if let Some(&old) = lookup.mft_to_node.get(record as usize)
                        && index.live(old)
                        && !lookup.reference_at(record).is_some_and(|old_ref| {
                            changes.get(&old_ref).is_some_and(Option::is_none)
                        })
                    {
                        return Err("A journal record reused an indexed file reference.".into());
                    }
                    let node = index.len() + added;
                    added += 1;
                    node as u32
                }
            };
            name_bytes += entry.name.len();
            nodes.insert(reference, (node, entry.is_dir));
        }
    }
    index.check_capacity(added, name_bytes)?;

    let mut updates = Vec::with_capacity(nodes.len());
    let mut parents = HashMap::with_capacity(nodes.len());
    let mut deleted = HashSet::new();
    for (reference, entry) in changes {
        if (reference & RECORD_MASK) == 5 {
            continue;
        }
        match entry {
            Some(entry) => {
                let (node, _) = nodes[&reference];
                let parent = nodes.get(&entry.parent).copied().or_else(|| {
                    let parent = existing(entry.parent)?;
                    Some((parent, index.is_dir(parent)))
                });
                let Some((parent, true)) = parent else {
                    return Err("A changed NTFS entry has no indexed parent.".into());
                };
                parents.insert(node, parent);
                updates.push((node, parent, reference, entry));
            }
            None => {
                if let Some(node) = existing(reference) {
                    deleted.insert(node);
                }
            }
        }
    }
    // Validate the resulting graph before mutating it. Renamed descendants can move out
    // of a deleted directory in the same journal window.
    let mut validated = HashSet::from([0]);
    for &(mut node, _, _, _) in &updates {
        let mut chain = HashSet::new();
        while !validated.contains(&node) {
            if node == NONE || !chain.insert(node) || deleted.contains(&node) {
                return Err("The NTFS journal produced an unreachable parent chain.".into());
            }
            let Some(parent) = parents
                .get(&node)
                .copied()
                .or_else(|| index.parents.get(node as usize).copied())
            else {
                return Err("An NTFS parent is unavailable.".into());
            };
            node = parent;
        }
        validated.extend(chain);
    }

    updates.sort_unstable_by_key(|update| update.0);
    index.reserve_patch(added, name_bytes);
    let mut reclassify = HashSet::new();
    let mut dirty = HashSet::new();
    let mut removals: HashMap<u32, HashSet<u32>> = HashMap::new();
    for (node, parent, reference, entry) in updates {
        if node as usize == index.len() {
            index.add(
                parent,
                &entry.name,
                entry.is_dir,
                entry.bytes,
                entry.modified,
            )?;
            index.mft.as_mut().unwrap().insert(node, reference);
            index.row_mut(parent).push(node);
            reclassify.insert(node);
        } else {
            let old_parent = index.parents[node as usize];
            if old_parent != parent {
                removals.entry(old_parent).or_default().insert(node);
                dirty.insert(old_parent);
                index.parents[node as usize] = parent;
                index.row_mut(parent).push(node);
                reclassify.insert(node);
            }
            if index.name(node) != entry.name {
                index.rename(node, &entry.name);
                reclassify.insert(node);
            }
            if !entry.is_dir {
                index.sizes[node as usize] = entry.bytes;
            }
            index.modified_unix[node as usize] = entry.modified;
        }
        dirty.insert(parent);
    }
    for &node in &deleted {
        let parent = index.parents[node as usize];
        removals.entry(parent).or_default().insert(node);
        dirty.insert(parent);
    }
    for (parent, removed) in removals {
        index
            .row_mut(parent)
            .retain(|child| !removed.contains(child));
    }
    for node in deleted {
        index.mark_deleted(node);
    }
    if !dirty.is_empty() {
        index.reroll(dirty, reclassify);
    }
    Ok(())
}

#[cfg(windows)]
mod platform {
    use std::fs::File;
    use std::os::windows::io::AsRawHandle;
    use std::path::Path;
    use std::sync::atomic::AtomicBool;

    use ntfs_reader::{HistorySize, Journal, JournalOptions, NextUsn, Reason};
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::IO::DeviceIoControl;
    use windows::Win32::System::Ioctl::FSCTL_GET_NTFS_FILE_RECORD;

    use super::*;
    use crate::storage::{check_cancel, mft_scanner as mft, walk_scanner::filetime_unix};

    const MAX_CHANGES: usize = 50_000;

    pub(in crate::storage) fn sync(
        index: &mut StorageIndex,
        root: &Path,
        cancel: &AtomicBool,
    ) -> Result<bool, String> {
        let Some(cursor) = index.mft.as_ref().and_then(|lookup| lookup.cursor) else {
            return Ok(false);
        };
        let raw = mft::raw_volume(root)?;
        let mut journal = Journal::new(
            raw.clone(),
            JournalOptions {
                next_usn: NextUsn::Custom(cursor),
                max_history_size: HistorySize::Limited(0),
                ..JournalOptions::default()
            },
        )
        .map_err(|err| err.to_string())?;
        if cursor.usn < journal.first_usn() {
            return Err("The NTFS change journal has wrapped.".into());
        }
        let mut references = HashSet::new();
        let mut count = 0;
        loop {
            check_cancel(cancel)?;
            let previous = journal.next_usn();
            let page = journal
                .read_sized(256 * 1024)
                .map_err(|err| err.to_string())?;
            count += page.records.len();
            if count > MAX_CHANGES {
                return Err("The NTFS change journal contains more than 50,000 records.".into());
            }
            for record in page.records {
                let reference = record
                    .file_id
                    .as_reference()
                    .ok_or("Unsupported NTFS journal file ID.")?;
                if reference & RECORD_MASK == 5 || record.reason == Reason::CLOSE {
                    continue;
                }
                references.insert(reference);
            }
            if page.caught_up {
                break;
            }
            if journal.next_usn() <= previous {
                return Err("The NTFS change journal stopped advancing.".into());
            }
        }
        if !references.is_empty() {
            let handle = File::open(raw.path()).map_err(|err| err.to_string())?;
            let mut output = vec![0; raw.file_record_size() as usize + 16];
            let mut changes = HashMap::with_capacity(references.len());
            for reference in references {
                check_cancel(cancel)?;
                let entry = read_record(&handle, reference, &mut output)?;
                changes.insert(reference, entry);
            }
            check_cancel(cancel)?;
            patch(index, changes)?;
        }
        index.mft.as_mut().unwrap().cursor = Some(journal.position());
        Ok(true)
    }

    fn read_record(
        handle: &File,
        reference: u64,
        output: &mut [u8],
    ) -> Result<Option<Entry>, String> {
        // The output starts with an i64 file reference and a u32 record length.
        let mut written = 0;
        let number = (reference & RECORD_MASK).to_le_bytes();
        unsafe {
            DeviceIoControl(
                HANDLE(handle.as_raw_handle()),
                FSCTL_GET_NTFS_FILE_RECORD,
                Some(number.as_ptr().cast()),
                number.len() as u32,
                Some(output.as_mut_ptr().cast()),
                output.len() as u32,
                Some(&mut written),
                None,
            )
        }
        .map_err(|err| format!("Cannot refresh NTFS file reference {reference:#x}: {err}"))?;
        let output = &mut output[..written as usize];
        let actual = mft::le64(output, 0).ok_or("Missing NTFS file reference.")?;
        if actual & RECORD_MASK != reference & RECORD_MASK {
            return Ok(None);
        }
        let len = mft::le32(output, 8).ok_or("Missing NTFS record length.")? as usize;
        let record = output
            .get_mut(12..12 + len)
            .ok_or("Incomplete NTFS file record.")?;
        let flags = mft::le16(record, 22).ok_or("Missing NTFS file flags.")?;
        if flags & 1 == 0 || mft::le16(record, 16) != Some((reference >> 48) as u16) {
            return Ok(None);
        }
        mft::fixup(record).ok_or("Invalid NTFS file record fixup.")?;
        let is_dir = flags & 2 != 0;
        let mut bytes = 0u64;
        let mut name = None;
        let mut modified = 0;
        let mut reparse = false;
        let mut wof = false;
        for (kind, attr) in mft::attributes(record).ok_or("Invalid NTFS attributes.")? {
            match kind {
                0x10 => {
                    let value = mft::resident(attr).ok_or("Missing NTFS standard information.")?;
                    modified =
                        filetime_unix(mft::le64(value, 8).ok_or("Missing NTFS modified time.")?);
                    reparse |= mft::le32(value, 32).unwrap_or(0) & 0x400 != 0;
                }
                0x20 => return Err("A changed NTFS file uses extension records.".into()),
                0x30 => {
                    let value = mft::resident(attr).ok_or("Missing NTFS file name.")?;
                    let namespace = *value.get(65).ok_or("Incomplete NTFS file name.")?;
                    if namespace != 2 && name.as_ref().is_none_or(|(preferred, _, _)| !preferred) {
                        let parent = mft::le64(value, 0).ok_or("Missing NTFS parent reference.")?;
                        let count = value[64] as usize;
                        let units = value
                            .get(66..66 + count * 2)
                            .ok_or("Incomplete NTFS file name.")?
                            .chunks_exact(2)
                            .map(|unit| u16::from_le_bytes([unit[0], unit[1]]))
                            .collect::<Vec<_>>();
                        name = Some((
                            namespace == 1 || namespace == 3,
                            parent,
                            String::from_utf16_lossy(&units),
                        ));
                    }
                }
                0x80 if !is_dir => {
                    bytes = bytes.saturating_add(
                        mft::data_bytes(attr).ok_or("Invalid NTFS data allocation.")?,
                    );
                }
                0xc0 => {
                    reparse = true;
                    wof = mft::resident(attr)
                        .is_some_and(|value| value.starts_with(&[0x17, 0, 0, 0x80]));
                }
                _ => {}
            }
        }
        if reparse && (is_dir || !wof) {
            return Ok(None);
        }
        let (_, parent, name) = name.ok_or("The NTFS record has no display name.")?;
        Ok(Some(Entry {
            parent,
            name,
            is_dir,
            bytes,
            modified,
        }))
    }
}

#[cfg(windows)]
pub(super) use platform::sync;

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;
    use std::sync::atomic::AtomicBool;

    use crate::contracts::FileCategory;
    use crate::storage::{arena::MftLookup, tests::IDENTITY};

    fn entry(parent: u64, name: &str, is_dir: bool, bytes: u64) -> Option<Entry> {
        Some(Entry {
            parent,
            name: name.into(),
            is_dir,
            bytes,
            modified: 120,
        })
    }

    #[test]
    fn patches_renames_moves_resizes_removals_and_parent_out_of_order_creation() {
        let mut index = StorageIndex::new(Path::new("C:\\"), 1000, IDENTITY);
        let old = index.add(0, "old", true, 0, 0).unwrap();
        let file = index.add(old, "logo.png", false, 10, 0).unwrap();
        let removed = index.add(old, "removed.txt", false, 4, 0).unwrap();
        let mut lookup = MftLookup::default();
        for (node, reference) in [(0, 5), (old, 6), (file, 7), (removed, 8)] {
            lookup.insert(node, reference);
        }
        index.mft = Some(lookup);
        index.finish(&AtomicBool::new(false)).unwrap();
        let root = index.root_id;
        let reused = (1 << 48) | 8;

        patch(
            &mut index,
            HashMap::from([
                (6, None),
                (7, entry(9, "banner.png", false, 20)),
                (8, None),
                (reused, entry(9, "new.md", false, 5)),
                (9, entry(5, "Temp", true, 0)),
            ]),
        )
        .unwrap();
        let lookup = index.mft.as_ref().unwrap();
        let temp = lookup.slot(9).unwrap();
        let fresh = lookup.slot(reused).unwrap();
        assert_eq!(lookup.slot(8), None);
        assert_eq!(index.slot(root + file).unwrap(), file);
        assert!(index.slot(root + old).is_err());
        assert!(index.slot(root + removed).is_err());
        assert_eq!(index.children(temp), [file, fresh]);
        assert_eq!(index.children(0), [temp]);
        assert_eq!(index.sizes[0], 25);
        assert_eq!(index.file_count(0), 2);
        assert_eq!(index.name(file), "banner.png");
        assert_eq!(index.category(file), FileCategory::Cache);
        assert_eq!(index.modified_unix[file as usize], 120);
    }

    #[test]
    fn rejects_unresolvable_or_cyclic_deltas_without_mutating_the_index() {
        let mut index = StorageIndex::new(Path::new("C:\\"), 1000, IDENTITY);
        let mut lookup = MftLookup::default();
        lookup.insert(0, 5);
        index.mft = Some(lookup);
        index.finish(&AtomicBool::new(false)).unwrap();
        for changes in [
            HashMap::from([(7, entry(99, "lost", false, 70))]),
            HashMap::from([(7, entry(8, "a", true, 0)), (8, entry(7, "b", true, 0))]),
        ] {
            assert!(patch(&mut index, changes).is_err());
            assert_eq!(index.len(), 1);
            assert!(index.children(0).is_empty());
        }
    }
}
