use std::path::Path;
use std::sync::atomic::AtomicBool;

use super::{FileIdentity, ScanProgress, StorageIndex};

pub(super) struct VolumeInfo {
    pub total_bytes: u64,
    pub is_ntfs: bool,
    pub identity: FileIdentity,
}

#[cfg(windows)]
mod platform {
    use std::collections::{HashMap, HashSet};
    use std::fs::{File, OpenOptions};
    use std::io;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use std::path::PathBuf;
    use std::sync::atomic::Ordering::Relaxed;
    use std::sync::{Arc, Mutex};

    use jwalk::WalkDirGeneric;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_COMPRESSED, FILE_ATTRIBUTE_DIRECTORY,
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_SPARSE_FILE, FILE_COMPRESSION_INFO,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_ID_INFO,
        FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
        FILE_STANDARD_INFO, FileCompressionInfo, FileIdInfo, FileStandardInfo, GetDiskFreeSpaceExW,
        GetFileInformationByHandle, GetFileInformationByHandleEx, GetVolumeInformationW,
    };
    use windows::core::PCWSTR;

    use super::*;
    use crate::contracts::ScanMethod;
    use crate::storage::check_cancel;

    pub(in crate::storage) const READ_SHARE: u32 = FILE_SHARE_READ.0;
    pub(in crate::storage) const ALL_SHARE: u32 =
        FILE_SHARE_READ.0 | FILE_SHARE_WRITE.0 | FILE_SHARE_DELETE.0;

    pub(in crate::storage) fn wide(path: &Path) -> Vec<u16> {
        path.as_os_str().encode_wide().chain([0]).collect()
    }

    pub(in crate::storage) fn open_path(path: &Path, share: u32) -> io::Result<File> {
        OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES.0)
            .share_mode(share)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0 | FILE_FLAG_OPEN_REPARSE_POINT.0)
            .open(path)
    }

    #[derive(Debug)]
    struct Entry {
        identity: FileIdentity,
        is_dir: bool,
        bytes: u64,
    }

    fn probe(file: &File, is_ntfs: bool, measure: bool) -> io::Result<Entry> {
        let handle = HANDLE(file.as_raw_handle());
        let mut file_info = BY_HANDLE_FILE_INFORMATION::default();
        unsafe { GetFileInformationByHandle(handle, &mut file_info) }.map_err(io::Error::other)?;
        let attributes = file_info.dwFileAttributes;
        if attributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
            return Err(io::Error::other("Reparse point"));
        }
        let identity = if is_ntfs {
            FileIdentity {
                volume: u64::from(file_info.dwVolumeSerialNumber),
                id: (u128::from(file_info.nFileIndexHigh) << 32)
                    | u128::from(file_info.nFileIndexLow),
            }
        } else {
            let mut id = FILE_ID_INFO::default();
            if unsafe {
                GetFileInformationByHandleEx(
                    handle,
                    FileIdInfo,
                    (&mut id as *mut FILE_ID_INFO).cast(),
                    size_of::<FILE_ID_INFO>() as u32,
                )
            }
            .is_ok()
            {
                FileIdentity {
                    volume: id.VolumeSerialNumber,
                    id: u128::from_le_bytes(id.FileId.Identifier),
                }
            } else {
                FileIdentity {
                    volume: u64::from(file_info.dwVolumeSerialNumber),
                    id: (u128::from(file_info.nFileIndexHigh) << 32)
                        | u128::from(file_info.nFileIndexLow),
                }
            }
        };
        if identity.id == 0 {
            return Err(io::Error::other("File identity is unavailable"));
        }
        let is_dir = attributes & FILE_ATTRIBUTE_DIRECTORY.0 != 0;
        let mut bytes = 0;
        if measure && !is_dir {
            let uses_compression =
                attributes & (FILE_ATTRIBUTE_COMPRESSED.0 | FILE_ATTRIBUTE_SPARSE_FILE.0) != 0;
            if uses_compression {
                let mut info = FILE_COMPRESSION_INFO::default();
                unsafe {
                    GetFileInformationByHandleEx(
                        handle,
                        FileCompressionInfo,
                        (&mut info as *mut FILE_COMPRESSION_INFO).cast(),
                        size_of::<FILE_COMPRESSION_INFO>() as u32,
                    )
                }
                .map_err(io::Error::other)?;
                bytes = info.CompressedFileSize.max(0) as u64;
            } else {
                let mut info = FILE_STANDARD_INFO::default();
                unsafe {
                    GetFileInformationByHandleEx(
                        handle,
                        FileStandardInfo,
                        (&mut info as *mut FILE_STANDARD_INFO).cast(),
                        size_of::<FILE_STANDARD_INFO>() as u32,
                    )
                }
                .map_err(io::Error::other)?;
                bytes = info.AllocationSize.max(0) as u64;
            }
        }
        Ok(Entry {
            identity,
            is_dir,
            bytes,
        })
    }

    pub(in crate::storage) fn verify(
        file: &File,
        is_ntfs: bool,
    ) -> io::Result<(FileIdentity, bool)> {
        let entry = probe(file, is_ntfs, false)?;
        Ok((entry.identity, entry.is_dir))
    }

    pub(in crate::storage) fn volume(root: &Path) -> Result<VolumeInfo, String> {
        let root_wide = wide(root);
        let mut total_bytes = 0;
        let mut filesystem = [0u16; 32];
        unsafe {
            GetDiskFreeSpaceExW(
                PCWSTR(root_wide.as_ptr()),
                None,
                Some(&mut total_bytes),
                None,
            )
            .map_err(|err| format!("Cannot read drive capacity: {err}"))?;
            GetVolumeInformationW(
                PCWSTR(root_wide.as_ptr()),
                None,
                None,
                None,
                None,
                Some(&mut filesystem),
            )
            .map_err(|err| format!("Cannot read drive filesystem: {err}"))?;
        }
        let is_ntfs =
            filesystem.starts_with(&[b'N'.into(), b'T'.into(), b'F'.into(), b'S'.into(), 0]);
        let root =
            open_path(root, ALL_SHARE).map_err(|err| format!("Cannot open drive root: {err}"))?;
        let (identity, is_dir) =
            verify(&root, is_ntfs).map_err(|err| format!("Cannot verify drive root: {err}"))?;
        if !is_dir {
            return Err("The drive root is unavailable.".into());
        }
        Ok(VolumeInfo {
            total_bytes,
            is_ntfs,
            identity,
        })
    }

    struct DirectoryGuard {
        _file: File,
        _parent: Option<Arc<DirectoryGuard>>,
    }

    pub(in crate::storage) fn scan(
        root: &Path,
        volume: &VolumeInfo,
        cancel: &Arc<AtomicBool>,
        progress: &ScanProgress,
    ) -> Result<StorageIndex, String> {
        let mut index = StorageIndex::new(root, volume.total_bytes, volume.identity);
        let root_file =
            open_path(root, READ_SHARE).map_err(|err| format!("Cannot pin drive root: {err}"))?;
        let (root_identity, _) =
            verify(&root_file, volume.is_ntfs).map_err(|err| err.to_string())?;
        if root_identity != volume.identity {
            return Err("The drive changed during the scan.".into());
        }
        let root_guard = Arc::new(DirectoryGuard {
            _file: root_file,
            _parent: None,
        });
        let pending_dirs = Mutex::new(HashMap::<PathBuf, Arc<DirectoryGuard>>::from([(
            root.into(),
            root_guard,
        )]));
        let is_ntfs = volume.is_ntfs;
        let volume_id = volume.identity.volume;
        let worker_cancel = cancel.clone();
        let walker = WalkDirGeneric::<((), Option<Entry>)>::new(root)
            .skip_hidden(false)
            .follow_links(false)
            .process_read_dir(move |depth, path, _, entries| {
                if depth.is_none() {
                    return;
                }
                let parent = pending_dirs.lock().unwrap().remove(path);
                let Some(parent) = parent else {
                    entries.clear();
                    return;
                };
                entries.retain_mut(|result| {
                    if worker_cancel.load(Relaxed) {
                        return false;
                    }
                    let Ok(entry) = result else { return false };
                    if entry.path_is_symlink() {
                        return false;
                    }
                    let path = entry.path();
                    let children = entry.read_children_path.is_some();
                    let share = if children { READ_SHARE } else { ALL_SHARE };
                    let Ok(file) = open_path(&path, share) else {
                        return false;
                    };
                    let Ok(info) = probe(&file, is_ntfs, true) else {
                        return false;
                    };
                    if info.identity.volume != volume_id || info.is_dir != children {
                        return false;
                    }
                    if children {
                        let guard = DirectoryGuard {
                            _file: file,
                            _parent: Some(parent.clone()),
                        };
                        pending_dirs.lock().unwrap().insert(path, Arc::new(guard));
                    }
                    entry.client_state = Some(info);
                    true
                });
            });

        let mut parents = vec![0];
        let mut seen_files = HashSet::new();
        let mut bytes = 0u64;
        let mut files = 0u64;
        for entry in walker {
            check_cancel(cancel)?;
            let Ok(entry) = entry else { continue };
            if entry.depth == 0 {
                if let Some(error) = entry.read_children_error {
                    return Err(format!("Cannot read drive root: {error}"));
                }
                continue;
            }
            let Some(info) = entry.client_state else {
                continue;
            };
            if !info.is_dir && !seen_files.insert(info.identity) {
                continue;
            }
            let parent = parents[entry.depth - 1];
            let id = index.add(
                parent,
                entry.file_name.to_string_lossy().into_owned(),
                info.is_dir,
                info.bytes,
                info.identity,
            );
            if info.is_dir {
                parents.truncate(entry.depth);
                parents.push(id);
            } else {
                files += 1;
                bytes = bytes.saturating_add(info.bytes);
                if files % 256 == 0 {
                    progress.update(ScanMethod::Walk, files, bytes);
                }
            }
        }
        check_cancel(cancel)?;
        progress.update(ScanMethod::Walk, files, bytes);
        Ok(index)
    }

}

#[cfg(windows)]
pub(super) use platform::{ALL_SHARE, READ_SHARE, open_path, scan, verify, volume, wide};

#[cfg(not(windows))]
pub(super) fn volume(_: &Path) -> Result<VolumeInfo, String> {
    Err("Storage scanning is available on Windows.".into())
}

#[cfg(not(windows))]
pub(super) fn scan(
    _: &Path,
    _: &VolumeInfo,
    _: &std::sync::Arc<AtomicBool>,
    _: &ScanProgress,
) -> Result<StorageIndex, String> {
    Err("Storage scanning is available on Windows.".into())
}
