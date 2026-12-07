use std::collections::HashSet;
use std::sync::atomic::AtomicBool;

use super::{FileIdentity, Storage, StorageIndex};
use crate::contracts::StorageSubtreeResponse;

fn batch_plan(index: &StorageIndex, ids: &[u32]) -> Result<(Vec<u32>, u32), String> {
    if ids.is_empty() {
        return Err("Select at least one item to recycle.".into());
    }
    let slots = ids
        .iter()
        .map(|&id| index.slot(id))
        .collect::<Result<Vec<_>, _>>()?;
    if slots.contains(&0) {
        return Err("The drive root is protected.".into());
    }
    let mut remaining: HashSet<_> = slots.iter().copied().collect();
    let mut seen = HashSet::new();
    let mut plan = Vec::new();
    for node in slots {
        // Deleting a directory already includes all selected descendants.
        if !index
            .ancestors(node)
            .skip(1)
            .any(|parent| remaining.contains(&parent))
            && seen.insert(node)
        {
            plan.push(node);
        }
    }
    let mut common: Vec<_> = index.ancestors(plan[0]).skip(1).collect();
    for &node in &plan[1..] {
        remaining.clear();
        remaining.extend(index.ancestors(node).skip(1));
        common.retain(|ancestor| remaining.contains(ancestor));
    }
    Ok((plan, common[0]))
}

fn apply_batch(
    index: &mut StorageIndex,
    plan: impl IntoIterator<Item = (u32, FileIdentity)>,
    mut move_item: impl FnMut(&StorageIndex, u32, FileIdentity) -> Result<(), String>,
) -> Result<(), String> {
    for (position, (node, identity)) in plan.into_iter().enumerate() {
        if let Err(err) = move_item(index, node, identity) {
            return Err(if position == 0 {
                err
            } else {
                format!("Moved {position} items before the batch stopped. {err}")
            });
        }
        index.detach(node);
    }
    Ok(())
}

#[cfg(windows)]
mod platform {
    use std::ffi::OsString;
    use std::fs::{File, canonicalize};
    use std::io;
    use std::os::windows::ffi::OsStringExt;
    use std::os::windows::fs::MetadataExt;
    use std::os::windows::process::CommandExt;
    use std::path::{Path, PathBuf};
    use std::process::Command;

    use windows::Win32::Storage::FileSystem::{FILE_SHARE_DELETE, GetDriveTypeW};
    use windows::Win32::System::Com::{
        CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
        CoUninitialize,
    };
    use windows::Win32::System::SystemInformation::GetWindowsDirectoryW;
    use windows::Win32::UI::Shell::{
        FOF_NO_UI, FOF_WANTNUKEWARNING, FOFX_EARLYFAILURE, FOFX_RECYCLEONDELETE, FileOperation,
        IFileOperation, IShellItem, SHCreateItemFromParsingName,
    };
    use windows::core::PCWSTR;

    use super::*;
    use crate::storage::arena::RECORD_MASK;
    use crate::storage::query::ViewOptions;
    use crate::storage::walk_scanner::{
        self, ALL_SHARE, READ_SHARE, VolumeInfo, filetime_unix, open_path, verify, volume, wide,
    };
    use crate::storage::{ScanProgress, check_cancel, drive_root};

    fn valid_component(name: &str) -> bool {
        !name.is_empty()
            && !name.ends_with(['.', ' '])
            && !name.contains(['\\', '/', ':', '<', '>', '"', '|', '?', '*', '\u{fffd}'])
            && !name.chars().any(char::is_control)
    }

    fn protected(name: &str) -> bool {
        [
            "Windows",
            "Program Files",
            "Program Files (x86)",
            "ProgramData",
            "System Volume Information",
            "$Recycle.Bin",
        ]
        .iter()
        .any(|protected| name.eq_ignore_ascii_case(protected))
    }

    #[cfg(test)]
    #[test]
    fn rejects_ambiguous_paths_and_protects_system_locations() {
        for name in [
            "..",
            "Documents\\media",
            "archive.zip:stream",
            "Windows. ",
            "bad\u{fffd}name",
        ] {
            assert!(!valid_component(name));
        }
        assert!(valid_component("archive (2).zip"));
        assert!(protected("WINDOWS"));
        assert!(protected("Program Files (x86)"));
        assert!(!protected("User Files"));
    }

    struct GuardedPath {
        path: PathBuf,
        identity: FileIdentity,
        is_ntfs: bool,
        _guards: Vec<File>,
    }

    fn guarded_path(
        index: &StorageIndex,
        drive: &str,
        node: u32,
        recycle: bool,
    ) -> Result<GuardedPath, String> {
        let chain: Vec<_> = index.ancestors(node).collect();
        if recycle && (chain.len() == 1 || protected(index.name(chain[chain.len() - 2]))) {
            return Err("This location is protected.".into());
        }
        let root = Path::new(drive);
        let mut canonical = PathBuf::from(format!(r"\\?\{drive}"));
        if canonicalize(root).map_err(|err| err.to_string())? != canonical {
            return Err("The drive root redirects to another location.".into());
        }
        let info = volume(root)?;
        if info.identity != index.identity {
            return Err("The drive changed after the scan.".into());
        }
        let mut path = PathBuf::from(drive);
        let mut guards = Vec::with_capacity(chain.len());
        let mut identity = info.identity;
        for &slot in chain.iter().rev() {
            if slot != 0 {
                let name = index.name(slot);
                if !valid_component(name) {
                    return Err("This item cannot safely be addressed through Explorer.".into());
                }
                path.push(name);
                canonical.push(name);
            }
            let share = if recycle && slot == node {
                READ_SHARE | FILE_SHARE_DELETE.0
            } else {
                READ_SHARE
            };
            let handle = open_path(&path, share)
                .map_err(|err| format!("Cannot open storage item: {err}"))?;
            let (current, directory) = verify(&handle, info.is_ntfs)
                .map_err(|err| format!("Cannot verify storage item: {err}"))?;
            let lookup = index
                .mft
                .as_ref()
                .filter(|lookup| lookup.has_reference(slot));
            let reference_mismatch = lookup.is_some_and(|lookup| {
                if slot == 0 {
                    current.id & u128::from(RECORD_MASK) != 5
                } else {
                    u64::try_from(current.id)
                        .ok()
                        .and_then(|id| lookup.slot(id))
                        != Some(slot)
                }
            });
            if current.volume != info.identity.volume
                || directory != index.is_dir(slot)
                || (slot == 0 && current != index.identity)
                || reference_mismatch
            {
                return Err(
                    "This item changed after the scan. Refresh the scan and try again.".into(),
                );
            }
            if recycle
                && slot == node
                && lookup.is_none()
                && index.modified_unix[slot as usize] != 0
            {
                let metadata = handle.metadata().map_err(|err| err.to_string())?;
                if filetime_unix(metadata.last_write_time()) != index.modified_unix[slot as usize]
                    || (!directory
                        && metadata.file_size().div_ceil(4096).saturating_mul(4096)
                            != index.sizes[slot as usize])
                {
                    return Err(
                        "This item changed after the scan. Refresh the scan and try again.".into(),
                    );
                }
            }
            identity = current;
            guards.push(handle);
        }
        if canonicalize(&path).map_err(|err| err.to_string())? != canonical {
            return Err("The storage item redirects to another location.".into());
        }
        Ok(GuardedPath {
            path,
            identity,
            is_ntfs: info.is_ntfs,
            _guards: guards,
        })
    }

    pub fn reveal_in_explorer(storage: &Storage, input: &str) -> Result<(), String> {
        let prefix = input
            .get(..3)
            .ok_or("Provide the absolute path of a scanned item.")?;
        if !prefix.ends_with(['\\', '/']) {
            return Err("Provide the absolute path of a scanned item.".into());
        }
        let drive = drive_root(prefix)?;
        let indexes = storage.indexes.read().unwrap();
        let index = indexes.get(&drive).ok_or("Scan this drive first.")?;
        let mut node = 0;
        for part in input[3..]
            .split(['\\', '/'])
            .filter(|part| !part.is_empty())
        {
            if !valid_component(part) {
                return Err("Provide the absolute path of a scanned item.".into());
            }
            node = index
                .children(node)
                .iter()
                .copied()
                .find(|&child| index.name(child) == part)
                .or_else(|| {
                    index
                        .children(node)
                        .iter()
                        .copied()
                        .find(|&child| index.name(child).eq_ignore_ascii_case(part))
                })
                .ok_or("This path is not present in the scan.")?;
        }
        let guarded = guarded_path(index, &drive, node, false)?;
        let mut windows_dir = [0u16; 260];
        let len = unsafe { GetWindowsDirectoryW(Some(&mut windows_dir)) } as usize;
        if len == 0 || len >= windows_dir.len() {
            return Err("Cannot locate the Windows directory.".into());
        }
        let explorer_path =
            PathBuf::from(OsString::from_wide(&windows_dir[..len])).join("explorer.exe");
        let mut explorer = Command::new(explorer_path);
        if node == 0 {
            explorer.arg(&guarded.path);
        } else {
            explorer.raw_arg(format!("/select,\"{}\"", guarded.path.display()));
        }
        explorer
            .spawn()
            .map_err(|err| format!("Cannot open Explorer: {err}"))?;
        Ok(())
    }

    struct ComApartment(bool);

    impl Drop for ComApartment {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    fn recycle(path: &Path, identity: FileIdentity, is_ntfs: bool) -> Result<(), String> {
        let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        if hr != windows::Win32::Foundation::RPC_E_CHANGED_MODE {
            hr.ok().map_err(|err| err.to_string())?;
        }
        let _apartment = ComApartment(hr.is_ok());
        let parsing_name = wide(path);
        unsafe {
            let operation: IFileOperation =
                CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER)
                    .map_err(|err| err.to_string())?;
            operation
                .SetOperationFlags(
                    FOF_NO_UI | FOF_WANTNUKEWARNING | FOFX_EARLYFAILURE | FOFX_RECYCLEONDELETE,
                )
                .map_err(|err| err.to_string())?;
            let item: IShellItem = SHCreateItemFromParsingName(PCWSTR(parsing_name.as_ptr()), None)
                .map_err(|err| err.to_string())?;
            operation
                .DeleteItem(&item, None)
                .map_err(|err| err.to_string())?;
            let current = open_path(path, READ_SHARE | FILE_SHARE_DELETE.0)
                .and_then(|handle| verify(&handle, is_ntfs))
                .map_err(|err| format!("Cannot verify storage item: {err}"))?;
            if current.0 != identity {
                return Err(
                    "This item changed after the scan. Refresh the scan and try again.".into(),
                );
            }
            operation
                .PerformOperations()
                .map_err(|err| err.to_string())?;
            if operation
                .GetAnyOperationsAborted()
                .map_err(|err| err.to_string())?
                .as_bool()
            {
                return Err("Windows could not move the item to the Recycle Bin.".into());
            }
        }
        Ok(())
    }

    pub fn move_many_to_recycle_bin(
        storage: &Storage,
        drive: &str,
        node_ids: &[u32],
    ) -> Result<StorageSubtreeResponse, String> {
        let drive = drive_root(drive)?;
        let root = wide(Path::new(&drive));
        const DRIVE_FIXED: u32 = 3;
        if unsafe { GetDriveTypeW(PCWSTR(root.as_ptr())) } != DRIVE_FIXED {
            return Err("The Recycle Bin requires a fixed local drive.".into());
        }
        let active = storage.active.lock().unwrap();
        if active.contains_key(&drive) {
            return Err(
                "Wait for the scan to finish before moving items to the Recycle Bin.".into(),
            );
        }
        let mut indexes = storage.indexes.write().unwrap();
        let index = indexes.get_mut(&drive).ok_or("Scan this drive first.")?;
        let (plan, parent) = batch_plan(index, node_ids)?;
        let identities = plan
            .iter()
            .map(|&node| guarded_path(index, &drive, node, true).map(|guard| guard.identity))
            .collect::<Result<Vec<_>, _>>()?;
        apply_batch(
            index,
            plan.into_iter().zip(identities),
            |index, node, identity| {
                let guard = guarded_path(index, &drive, node, true)?;
                if guard.identity != identity {
                    return Err("This item changed while preparing the batch.".into());
                }
                recycle(&guard.path, identity, guard.is_ntfs)?;
                match open_path(&guard.path, ALL_SHARE) {
                    Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
                    Ok(handle)
                        if verify(&handle, guard.is_ntfs)
                            .is_ok_and(|(current, _)| current != identity) =>
                    {
                        Ok(())
                    }
                    _ => Err(
                        "Windows did not confirm that the item was recycled. Refresh the scan."
                            .into(),
                    ),
                }
            },
        )?;
        index.meta.scanned_at_unix = crate::storage::now_unix();
        let response = index.subtree(index.root_id + parent, ViewOptions::default());
        drop(indexes);
        drop(active);
        if response.is_ok() {
            storage.persist_drive(&drive);
        }
        response
    }

    pub(in crate::storage) fn rescan_folder(
        storage: &Storage,
        drive: &str,
        node_id: u32,
        cancel: &AtomicBool,
    ) -> Result<StorageSubtreeResponse, String> {
        let (guard, info) = {
            let indexes = storage.indexes.read().unwrap();
            let index = indexes.get(drive).ok_or("Scan this drive first.")?;
            let node = index.slot(node_id)?;
            if !index.is_dir(node) {
                return Err("Choose a folder to rescan.".into());
            }
            let guard = guarded_path(index, drive, node, false)?;
            let info = VolumeInfo {
                total_bytes: index.total_drive_bytes,
                is_ntfs: guard.is_ntfs,
                identity: guard.identity,
            };
            (guard, info)
        };
        let mut fresh = walk_scanner::scan(&guard.path, &info, cancel, &ScanProgress::default())?;
        fresh.build_rows(cancel)?;
        let mut indexes = storage.indexes.write().unwrap();
        check_cancel(cancel)?;
        let index = indexes.get_mut(drive).ok_or("Scan this drive first.")?;
        index.replace_folder(index.slot(node_id)?, &fresh)?;
        index.meta.scanned_at_unix = crate::storage::now_unix();
        let response = index.subtree(node_id, ViewOptions::default());
        drop(indexes);
        if response.is_ok() {
            storage.persist_drive(drive);
        }
        response
    }
}

#[cfg(windows)]
pub(super) use platform::rescan_folder;
#[cfg(windows)]
pub use platform::{move_many_to_recycle_bin, reveal_in_explorer};

#[cfg(not(windows))]
pub fn reveal_in_explorer(_: &Storage, _: &str) -> Result<(), String> {
    Err("Explorer is available on Windows.".into())
}

#[cfg(not(windows))]
pub fn move_many_to_recycle_bin(
    _: &Storage,
    _: &str,
    _: &[u32],
) -> Result<StorageSubtreeResponse, String> {
    Err("The Recycle Bin is available on Windows.".into())
}

pub fn move_to_recycle_bin(
    storage: &Storage,
    drive: &str,
    node_id: u32,
) -> Result<StorageSubtreeResponse, String> {
    move_many_to_recycle_bin(storage, drive, &[node_id])
}

#[cfg(not(windows))]
pub(super) fn rescan_folder(
    _: &Storage,
    _: &str,
    _: u32,
    _: &AtomicBool,
) -> Result<StorageSubtreeResponse, String> {
    Err("Storage scanning is available on Windows.".into())
}

#[cfg(test)]
mod tests {
    use std::{path::Path, sync::atomic::AtomicBool};

    use super::*;
    use crate::contracts::FileCategory;
    use crate::storage::tests::IDENTITY;

    #[test]
    fn batch_validates_ids_and_deduplicates_descendants_before_recycling() {
        let mut index = StorageIndex::new(Path::new("C:\\"), 1000, IDENTITY);
        let parent = index.add(0, "Mixed", true, 0, 0).unwrap();
        let directory = index.add(parent, "Videos", true, 0, 0).unwrap();
        let descendant = index
            .add(directory, "recording.mp4", false, 100, 0)
            .unwrap();
        let outside = index.add(0, "build.rs", false, 50, 0).unwrap();
        index.add(parent, "notes.txt", false, 10, 0).unwrap();
        index.finish(&AtomicBool::new(false)).unwrap();
        let start = index.root_id;
        assert!(batch_plan(&index, &[]).is_err());
        assert!(batch_plan(&index, &[start]).is_err());
        assert!(batch_plan(&index, &[start + directory, u32::MAX]).is_err());

        let (plan, response_parent) = batch_plan(
            &index,
            &[
                start + descendant,
                start + directory,
                start + directory,
                start + outside,
            ],
        )
        .unwrap();
        assert_eq!(
            (plan.as_slice(), response_parent),
            ([directory, outside].as_slice(), 0)
        );
        let result = apply_batch(
            &mut index,
            plan.into_iter().map(|node| (node, IDENTITY)),
            |_, node, _| {
                if node == directory {
                    Ok(())
                } else {
                    Err("Mock Shell failure.".into())
                }
            },
        );
        assert_eq!(
            result.unwrap_err(),
            "Moved 1 items before the batch stopped. Mock Shell failure."
        );
        assert!(index.slot(start + directory).is_err());
        assert!(index.slot(start + descendant).is_err());
        assert_eq!((index.sizes[0], index.file_count(0)), (60, 2));
        assert_eq!(index.children(0), [outside, parent]);
        assert_eq!(index.category(0), FileCategory::Dev);
        assert_eq!(index.category(parent), FileCategory::Documents);

        apply_batch(&mut index, [(outside, IDENTITY)], |_, _, _| Ok(())).unwrap();
        assert_eq!((index.sizes[0], index.file_count(0)), (10, 1));
    }

    #[test]
    fn replacing_folder_preserves_sibling_ids_and_invalidates_removed_ids() {
        let mut index = StorageIndex::new(Path::new("C:\\"), 1000, IDENTITY);
        let folder = index.add(0, "Temp", true, 0, 0).unwrap();
        let old = index.add(folder, "old.tmp", false, 10, 0).unwrap();
        let sibling = index.add(0, "keep.txt", false, 30, 0).unwrap();
        index.finish(&AtomicBool::new(false)).unwrap();
        let mut fresh = StorageIndex::new(Path::new("C:\\Temp"), 1000, IDENTITY);
        fresh.add(0, "updated.md", false, 40, 100).unwrap();
        fresh.finish(&AtomicBool::new(false)).unwrap();

        index.replace_folder(folder, &fresh).unwrap();
        assert!(!index.live(old));
        assert!(index.live(sibling));
        assert_eq!(index.children(0), [folder, sibling]);
        let child = index.children(folder)[0];
        assert_eq!(index.name(child), "updated.md");
        assert_eq!(index.category(child), FileCategory::Cache);
        assert_eq!((index.sizes[0], index.file_count(0)), (70, 2));
    }
}
