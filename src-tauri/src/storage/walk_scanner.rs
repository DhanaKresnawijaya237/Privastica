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
    use std::ffi::OsString;
    use std::fs::{File, OpenOptions};
    use std::io;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use std::os::windows::io::AsRawHandle;
    use std::path::PathBuf;
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicU64, Ordering::Relaxed};

    use windows::Win32::Foundation::{
        ERROR_FILE_NOT_FOUND, ERROR_INVALID_PARAMETER, ERROR_NO_MORE_FILES, ERROR_NOT_SUPPORTED,
        HANDLE,
    };
    use windows::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_ID_INFO,
        FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
        FIND_FIRST_EX_FLAGS, FIND_FIRST_EX_LARGE_FETCH, FileIdInfo, FindClose, FindExInfoBasic,
        FindExSearchNameMatch, FindFirstFileExW, FindNextFileW, GetDiskFreeSpaceExW,
        GetFileInformationByHandle, GetFileInformationByHandleEx, GetVolumeInformationW,
        WIN32_FIND_DATAW,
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

    pub(in crate::storage) fn verify(
        file: &File,
        is_ntfs: bool,
    ) -> io::Result<(FileIdentity, bool)> {
        let handle = HANDLE(file.as_raw_handle());
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        unsafe { GetFileInformationByHandle(handle, &mut info) }.map_err(io::Error::other)?;
        if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
            return Err(io::Error::other("Reparse point"));
        }
        let mut identity = FileIdentity {
            volume: u64::from(info.dwVolumeSerialNumber),
            id: (u128::from(info.nFileIndexHigh) << 32) | u128::from(info.nFileIndexLow),
        };
        if !is_ntfs {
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
                identity = FileIdentity {
                    volume: id.VolumeSerialNumber,
                    id: u128::from_le_bytes(id.FileId.Identifier),
                };
            }
        }
        if identity.id == 0 {
            return Err(io::Error::other("File identity is unavailable"));
        }
        Ok((
            identity,
            info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY.0 != 0,
        ))
    }

    pub(in crate::storage) fn filetime_unix(ticks: u64) -> u32 {
        const UNIX_EPOCH_TICKS: u64 = 116_444_736_000_000_000;
        u32::try_from(ticks.saturating_sub(UNIX_EPOCH_TICKS) / 10_000_000).unwrap_or(u32::MAX)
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

    struct FindHandle(HANDLE);

    impl Drop for FindHandle {
        fn drop(&mut self) {
            let _ = unsafe { FindClose(self.0) };
        }
    }

    struct Entry {
        name: OsString,
        is_dir: bool,
        bytes: u64,
        modified: u32,
    }

    fn enumerate(dir: &Path, cancel: &AtomicBool) -> Result<Vec<Entry>, windows::core::Error> {
        let pattern = wide(&dir.join("*"));
        let mut data = WIN32_FIND_DATAW::default();
        let mut first = |flags| unsafe {
            FindFirstFileExW(
                PCWSTR(pattern.as_ptr()),
                FindExInfoBasic,
                (&mut data as *mut WIN32_FIND_DATAW).cast(),
                FindExSearchNameMatch,
                None,
                flags,
            )
        };
        let mut result = first(FIND_FIRST_EX_LARGE_FETCH);
        if result.as_ref().is_err_and(|err| {
            [
                ERROR_INVALID_PARAMETER.to_hresult(),
                ERROR_NOT_SUPPORTED.to_hresult(),
            ]
            .contains(&err.code())
        }) {
            result = first(FIND_FIRST_EX_FLAGS(0));
        }
        let handle = match result {
            Ok(handle) => FindHandle(handle),
            Err(err) if err.code() == ERROR_FILE_NOT_FOUND.to_hresult() => return Ok(Vec::new()),
            Err(err) => return Err(err),
        };
        let mut entries = Vec::new();
        loop {
            if cancel.load(Relaxed) {
                break;
            }
            let name =
                &data.cFileName[..data.cFileName.iter().position(|&ch| ch == 0).unwrap_or(260)];
            if !matches!(name, [46] | [46, 46])
                && data.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT.0 == 0
            {
                let is_dir = data.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY.0 != 0;
                let size = (u64::from(data.nFileSizeHigh) << 32) | u64::from(data.nFileSizeLow);
                let time = data.ftLastWriteTime;
                entries.push(Entry {
                    name: OsString::from_wide(name),
                    is_dir,
                    bytes: if is_dir {
                        0
                    } else {
                        size.div_ceil(4096).saturating_mul(4096)
                    },
                    modified: filetime_unix(
                        (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime),
                    ),
                });
            }
            if let Err(err) = unsafe { FindNextFileW(handle.0, &mut data) } {
                if err.code() != ERROR_NO_MORE_FILES.to_hresult() {
                    return Err(err);
                }
                break;
            }
        }
        Ok(entries)
    }

    struct Walk<'a> {
        index: Mutex<StorageIndex>,
        error: Mutex<Option<String>>,
        cancel: &'a AtomicBool,
        progress: &'a ScanProgress,
        files: AtomicU64,
        bytes: AtomicU64,
    }

    impl Walk<'_> {
        fn directory<'scope>(
            &'scope self,
            scope: &rayon::Scope<'scope>,
            path: PathBuf,
            parent: u32,
        ) {
            if self.cancel.load(Relaxed) {
                return;
            }
            let entries = match enumerate(&path, self.cancel) {
                Ok(entries) => entries,
                Err(err) => {
                    if parent == 0 {
                        *self.error.lock().unwrap() = Some(format!("Cannot read scan root: {err}"));
                    }
                    return;
                }
            };
            let mut dirs = Vec::new();
            let mut files = 0;
            let mut bytes = 0u64;
            {
                let mut index = self.index.lock().unwrap();
                for entry in entries {
                    let added = index.add(
                        parent,
                        &entry.name.to_string_lossy(),
                        entry.is_dir,
                        entry.bytes,
                        entry.modified,
                    );
                    let node = match added {
                        Ok(node) => node,
                        Err(err) => {
                            *self.error.lock().unwrap() = Some(err);
                            self.cancel.store(true, Relaxed);
                            return;
                        }
                    };
                    if entry.is_dir {
                        dirs.push((path.join(entry.name), node));
                    } else {
                        files += 1;
                        bytes = bytes.saturating_add(entry.bytes);
                    }
                }
            }
            self.files.fetch_add(files, Relaxed);
            self.bytes.fetch_add(bytes, Relaxed);
            if files > 0 {
                self.progress.update(
                    ScanMethod::Walk,
                    self.files.load(Relaxed),
                    self.bytes.load(Relaxed),
                );
            }
            for (path, node) in dirs {
                scope.spawn(move |scope| self.directory(scope, path, node));
            }
        }
    }

    pub(in crate::storage) fn scan(
        root: &Path,
        volume: &VolumeInfo,
        cancel: &AtomicBool,
        progress: &ScanProgress,
    ) -> Result<StorageIndex, String> {
        let mut index = StorageIndex::new(root, volume.total_bytes, volume.identity);
        let root_file =
            open_path(root, ALL_SHARE).map_err(|err| format!("Cannot open scan root: {err}"))?;
        let (identity, is_dir) =
            verify(&root_file, volume.is_ntfs).map_err(|err| err.to_string())?;
        if identity != volume.identity || !is_dir {
            return Err("The scan root changed during the scan.".into());
        }
        let modified = root_file
            .metadata()
            .map_err(|err| err.to_string())?
            .last_write_time();
        index.modified_unix[0] = filetime_unix(modified);
        let walk = Walk {
            index: Mutex::new(index),
            error: Mutex::new(None),
            cancel,
            progress,
            files: AtomicU64::new(0),
            bytes: AtomicU64::new(0),
        };
        // Keep extended-length paths for enumeration and the ordinary drive path in the arena.
        let path = std::fs::canonicalize(root).map_err(|err| err.to_string())?;
        rayon::scope(|scope| walk.directory(scope, path, 0));
        if let Some(err) = walk.error.into_inner().unwrap() {
            return Err(err);
        }
        check_cancel(cancel)?;
        Ok(walk.index.into_inner().unwrap())
    }
}

#[cfg(all(windows, test))]
mod tests {
    use super::*;

    #[test]
    fn walk_reads_file_entries_and_skips_junctions() {
        let fixture = std::env::temp_dir().join(format!("privastica-walk-{}", std::process::id()));
        std::fs::create_dir(&fixture).unwrap();
        let directory = fixture.join("directory");
        std::fs::create_dir(&directory).unwrap();
        std::fs::write(directory.join("original.txt"), b"one disk allocation").unwrap();
        std::fs::hard_link(directory.join("original.txt"), fixture.join("alias.txt")).unwrap();
        let junction = directory.join("loop");
        let status = std::process::Command::new("cmd.exe")
            .args(["/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&fixture)
            .output()
            .unwrap()
            .status;
        assert!(status.success());
        let identity = verify(&open_path(&fixture, ALL_SHARE).unwrap(), true)
            .unwrap()
            .0;
        let volume = VolumeInfo {
            total_bytes: 1024,
            is_ntfs: true,
            identity,
        };
        let cancel = AtomicBool::new(false);
        let result = scan(&fixture, &volume, &cancel, &ScanProgress::default());
        std::fs::remove_dir(&junction).unwrap();
        std::fs::remove_file(directory.join("original.txt")).unwrap();
        std::fs::remove_file(fixture.join("alias.txt")).unwrap();
        std::fs::remove_dir(&directory).unwrap();
        std::fs::remove_dir(&fixture).unwrap();
        let mut index = result.unwrap();
        index.finish(&cancel).unwrap();
        assert_eq!(index.len(), 4);
        assert_eq!(index.file_count(0), 2);
        assert_eq!(index.sizes[0], 8192);
        assert!(index.modified_unix.iter().all(|&modified| modified > 0));
    }
}

#[cfg(windows)]
pub(in crate::storage) use platform::{
    ALL_SHARE, READ_SHARE, filetime_unix, open_path, verify, wide,
};
#[cfg(windows)]
pub(super) use platform::{scan, volume};

#[cfg(not(windows))]
pub(super) fn volume(_: &Path) -> Result<VolumeInfo, String> {
    Err("Storage scanning is available on Windows.".into())
}

#[cfg(not(windows))]
pub(super) fn scan(
    _: &Path,
    _: &VolumeInfo,
    _: &AtomicBool,
    _: &ScanProgress,
) -> Result<StorageIndex, String> {
    Err("Storage scanning is available on Windows.".into())
}
