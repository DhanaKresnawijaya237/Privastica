use super::{DEFAULT_DEPTH, DEFAULT_RATIO, StorageIndex};
use crate::contracts::{FileCategory, StorageSubtreeResponse};

impl StorageIndex {
    fn detach(&mut self, id: u32) -> Result<u32, String> {
        let node = self.node(id)?;
        let parent = node.parent_id.ok_or("The drive root is protected.")?;
        let (size, files) = (node.size_bytes, node.file_count);
        let root = self.root_id;
        self.nodes[(parent - root) as usize]
            .children_ids
            .retain(|&child| child != id);

        let mut removed = vec![id];
        while let Some(id) = removed.pop() {
            let node = &mut self.nodes[(id - root) as usize];
            node.parent_id = None;
            node.name = String::new();
            removed.extend(std::mem::take(&mut node.children_ids));
        }

        let mut next = Some(parent);
        let mut changed_child = None;
        while let Some(id) = next {
            let offset = (id - root) as usize;
            let (parents, children) = self.nodes.split_at_mut(offset + 1);
            let node = &mut parents[offset];
            node.size_bytes = node.size_bytes.saturating_sub(size);
            node.file_count = node.file_count.saturating_sub(files);
            if let Some(child) = changed_child
                && let Some(position) = node.children_ids.iter().position(|&id| id == child)
            {
                node.children_ids.remove(position);
                let key = |id| {
                    (
                        std::cmp::Reverse(children[(id - root) as usize - offset - 1].size_bytes),
                        id,
                    )
                };
                let new_position = node
                    .children_ids
                    .partition_point(|&id| key(id) < key(child));
                node.children_ids.insert(new_position, child);
            }
            if self.details[offset].path_rule.is_none() {
                node.category = node
                    .children_ids
                    .first()
                    .map_or(FileCategory::Other, |&child| {
                        children[(child - root) as usize - offset - 1]
                            .category
                            .clone()
                    });
            }
            next = node.parent_id;
            changed_child = Some(id);
        }
        self.groups = Default::default();
        Ok(parent)
    }
}

#[cfg(windows)]
mod platform {
    use std::ffi::OsString;
    use std::fs::{File, canonicalize};
    use std::os::windows::ffi::OsStringExt;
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
    use crate::storage::walk_scanner::{ALL_SHARE, READ_SHARE, open_path, verify, volume, wide};
    use crate::storage::{FileIdentity, Storage, drive_root};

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

    fn guarded_path(
        index: &StorageIndex,
        drive: &str,
        id: u32,
        recycle: bool,
    ) -> Result<(PathBuf, Vec<File>, bool), String> {
        let mut chain = Vec::new();
        let mut next = Some(id);
        while let Some(id) = next {
            let offset = index
                .offset(id)
                .ok_or("Storage item is no longer available. Refresh the scan.")?;
            let node = &index.nodes[offset];
            chain.push((node, index.details[offset].identity));
            next = node.parent_id;
        }
        chain.reverse();
        if recycle && (chain.len() == 1 || protected(&chain[1].0.name)) {
            return Err("This location is protected.".into());
        }
        let root = Path::new(drive);
        let canonical_root = PathBuf::from(format!(r"\\?\{drive}"));
        if canonicalize(root).map_err(|err| err.to_string())? != canonical_root {
            return Err("The drive root redirects to another location.".into());
        }
        let info = volume(root)?;
        let mut path = PathBuf::from(drive);
        let mut canonical = canonical_root;
        let mut guards = Vec::new();
        let len = chain.len();
        for (position, (node, identity)) in chain.into_iter().enumerate() {
            if position != 0 {
                if !valid_component(&node.name) {
                    return Err("This item cannot safely be addressed through Explorer.".into());
                }
                path.push(&node.name);
                canonical.push(&node.name);
            }
            let share = if recycle && position + 1 == len {
                READ_SHARE | FILE_SHARE_DELETE.0
            } else {
                READ_SHARE
            };
            let handle = open_path(&path, share)
                .map_err(|err| format!("Cannot open storage item: {err}"))?;
            let current = verify(&handle, info.is_ntfs)
                .map_err(|err| format!("Cannot verify storage item: {err}"))?;
            if current != (identity, node.is_dir) {
                return Err(
                    "This item changed after the scan. Refresh the scan and try again.".into(),
                );
            }
            guards.push(handle);
        }
        if canonicalize(&path).map_err(|err| err.to_string())? != canonical {
            return Err("The storage item redirects to another location.".into());
        }
        Ok((path, guards, info.is_ntfs))
    }

    pub fn reveal_in_explorer(storage: &Storage, input: &str) -> Result<(), String> {
        let prefix = input
            .get(..3)
            .ok_or("Provide the absolute path of a scanned item.")?;
        if !prefix.ends_with(['\\', '/']) {
            return Err("Provide the absolute path of a scanned item.".into());
        }
        let drive = drive_root(prefix)?;
        let index = storage.indexes.read().unwrap();
        let index = index.get(&drive).ok_or("Scan this drive first.")?;
        let mut id = index.root_id;
        for part in input[3..]
            .split(['\\', '/'])
            .filter(|part| !part.is_empty())
        {
            if !valid_component(part) {
                return Err("Provide the absolute path of a scanned item.".into());
            }
            let node = index.node(id)?;
            let child = node
                .children_ids
                .iter()
                .find(|&&child| index.nodes[(child - index.root_id) as usize].name == part)
                .or_else(|| {
                    node.children_ids.iter().find(|&&child| {
                        index.nodes[(child - index.root_id) as usize]
                            .name
                            .eq_ignore_ascii_case(part)
                    })
                })
                .ok_or("This path is not present in the scan.")?;
            id = *child;
        }
        let (path, _guards, _) = guarded_path(index, &drive, id, false)?;
        let mut windows_dir = [0u16; 260];
        let len = unsafe { GetWindowsDirectoryW(Some(&mut windows_dir)) } as usize;
        if len == 0 || len >= windows_dir.len() {
            return Err("Cannot locate the Windows directory.".into());
        }
        let explorer_path =
            PathBuf::from(OsString::from_wide(&windows_dir[..len])).join("explorer.exe");
        let mut explorer = Command::new(explorer_path);
        if id == index.root_id {
            explorer.arg(path);
        } else {
            explorer.raw_arg(format!("/select,\"{}\"", path.display()));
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

    pub fn move_to_recycle_bin(
        storage: &Storage,
        drive: &str,
        node_id: u32,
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
        let (path, _guards, is_ntfs) = guarded_path(index, &drive, node_id, true)?;
        let offset = index
            .offset(node_id)
            .ok_or("Storage item is no longer available.")?;
        recycle(&path, index.details[offset].identity, is_ntfs)?;
        match open_path(&path, ALL_SHARE) {
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            _ => {
                return Err(
                    "Windows did not confirm that the storage item was recycled. Refresh the scan."
                        .into(),
                );
            }
        }
        let parent = index.detach(node_id)?;
        index.subtree(parent, DEFAULT_DEPTH, DEFAULT_RATIO)
    }

}

#[cfg(windows)]
pub use platform::{move_to_recycle_bin, reveal_in_explorer};

#[cfg(not(windows))]
pub fn reveal_in_explorer(_: &super::Storage, _: &str) -> Result<(), String> {
    Err("Explorer is available on Windows.".into())
}

#[cfg(not(windows))]
pub fn move_to_recycle_bin(
    _: &super::Storage,
    _: &str,
    _: u32,
) -> Result<StorageSubtreeResponse, String> {
    Err("The Recycle Bin is available on Windows.".into())
}
