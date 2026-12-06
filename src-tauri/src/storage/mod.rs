mod actions;
mod arena;
mod classifier;
mod mft_scanner;
mod query;
mod usn_sync;
mod walk_scanner;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use crate::contracts::{
    BloatSummary, ScanMethod, StorageFilterPreset, StorageGroupBy, StorageScanEvent,
    StorageSearchResponse, StorageSubtreeResponse,
};
use arena::StorageIndex;
use query::ViewOptions;

pub use actions::{move_many_to_recycle_bin, move_to_recycle_bin, reveal_in_explorer};

const SYNTHETIC_START: u32 = 1 << 31;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);

#[derive(Default)]
pub struct Storage {
    indexes: RwLock<HashMap<String, StorageIndex>>,
    active: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct FileIdentity {
    volume: u64,
    id: u128,
}

fn drive_root(drive: &str) -> Result<String, String> {
    match drive.as_bytes() {
        [letter] | [letter, b':'] | [letter, b':', b'\\' | b'/']
            if letter.is_ascii_alphabetic() =>
        {
            Ok(format!("{}:\\", (*letter as char).to_ascii_uppercase()))
        }
        _ => Err("Choose a local drive by letter.".into()),
    }
}

fn check_cancel(cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Relaxed) {
        return Err("Storage scan cancelled.".into());
    }
    Ok(())
}

#[derive(Default)]
struct ScanProgress(Mutex<Option<(ScanMethod, u64, u64)>>);

impl ScanProgress {
    fn update(&self, method: ScanMethod, files: u64, bytes: u64) {
        *self.0.lock().unwrap() = Some((method, files, bytes));
    }

    fn event(&self) -> Option<StorageScanEvent> {
        let state = self.0.lock().unwrap();
        state
            .as_ref()
            .map(|(method, files, bytes)| StorageScanEvent::Progress {
                scanned_files: *files,
                scanned_bytes: *bytes,
                method: method.clone(),
            })
    }
}

struct ScanOutcome {
    new_index: Option<StorageIndex>,
    root_id: u32,
    total_bytes: u64,
    method: ScanMethod,
    fallback_reason: Option<String>,
}

impl Storage {
    fn begin(&self, drive: &str) -> Result<Arc<AtomicBool>, String> {
        let mut active = self.active.lock().unwrap();
        if active.contains_key(drive) {
            return Err("This drive is already being scanned.".into());
        }
        let cancel = Arc::new(AtomicBool::new(false));
        active.insert(drive.into(), cancel.clone());
        Ok(cancel)
    }

    pub fn scan_drive(
        self: &Arc<Self>,
        drive: &str,
        on_event: impl Fn(StorageScanEvent) -> bool + Send + 'static,
    ) -> Result<(), String> {
        self.scan_drive_with_options(drive, false, on_event)
    }

    pub fn scan_drive_with_options(
        self: &Arc<Self>,
        drive: &str,
        force_full: bool,
        on_event: impl Fn(StorageScanEvent) -> bool + Send + 'static,
    ) -> Result<(), String> {
        let drive = drive_root(drive)?;
        let runtime = tokio::runtime::Handle::try_current()
            .map_err(|_| "Storage scanning requires a Tokio runtime.".to_string())?;
        let cancel = self.begin(&drive)?;
        let storage = self.clone();
        let start = Instant::now();
        runtime.spawn(async move {
            let progress = Arc::new(ScanProgress::default());
            let worker_progress = progress.clone();
            let worker_cancel = cancel.clone();
            let worker_storage = storage.clone();
            let root = PathBuf::from(&drive);
            let mut worker = tokio::task::spawn_blocking(move || {
                worker_storage.scan(&root, force_full, &worker_cancel, &worker_progress)
            });
            let mut interval = tokio::time::interval(PROGRESS_INTERVAL);
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            let outcome = loop {
                tokio::select! {
                    result = &mut worker => break result.map_err(|err| err.to_string()).and_then(|result| result),
                    _ = interval.tick() => {
                        if !cancel.load(Relaxed) && let Some(event) = progress.event() && !on_event(event) {
                            cancel.store(true, Relaxed);
                        }
                    }
                }
            };
            let mut active = storage.active.lock().unwrap();
            let event = match check_cancel(&cancel).and(outcome) {
                Ok(outcome) => {
                    if let Some(index) = outcome.new_index {
                        storage.indexes.write().unwrap().insert(drive.clone(), index);
                    }
                    StorageScanEvent::Complete {
                        root_id: outcome.root_id,
                        total_bytes: outcome.total_bytes,
                        duration_ms: start.elapsed().as_millis() as u64,
                        method: outcome.method,
                        fallback_reason: outcome.fallback_reason,
                    }
                }
                Err(message) => StorageScanEvent::Error { message },
            };
            active.remove(&drive);
            drop(active);
            on_event(event);
        });
        Ok(())
    }

    fn scan(
        &self,
        root: &Path,
        force_full: bool,
        cancel: &AtomicBool,
        progress: &ScanProgress,
    ) -> Result<ScanOutcome, String> {
        check_cancel(cancel)?;
        let volume = walk_scanner::volume(root)?;
        let mut fallback_reason = None;
        if volume.is_ntfs && crate::telemetry::capabilities::is_elevated() {
            #[cfg(windows)]
            if !force_full {
                let mut indexes = self.indexes.write().unwrap();
                if let Some(index) = indexes.get_mut(root.to_string_lossy().as_ref())
                    && index.identity == volume.identity
                {
                    progress.update(ScanMethod::Usn, 0, 0);
                    match usn_sync::sync(index, root, cancel) {
                        Ok(true) => {
                            index.total_drive_bytes = volume.total_bytes;
                            return Ok(ScanOutcome {
                                new_index: None,
                                root_id: index.root_id,
                                total_bytes: index.sizes[0],
                                method: ScanMethod::Usn,
                                fallback_reason: None,
                            });
                        }
                        Ok(false) => {}
                        Err(err) => {
                            check_cancel(cancel)?;
                            eprintln!("NTFS delta scan failed for {}: {err}", root.display());
                            fallback_reason = Some(err);
                        }
                    }
                }
            }
            progress.update(ScanMethod::Mft, 0, 0);
            match mft_scanner::scan(root, &volume, cancel, progress).and_then(|mut index| {
                index.finish(cancel)?;
                Ok(index)
            }) {
                Ok(index) => {
                    return Ok(ScanOutcome {
                        root_id: index.root_id,
                        total_bytes: index.sizes[0],
                        new_index: Some(index),
                        method: ScanMethod::Mft,
                        fallback_reason,
                    });
                }
                Err(err) => {
                    eprintln!("MFT scan failed for {}: {err}", root.display());
                    fallback_reason = Some(err);
                    check_cancel(cancel)?;
                }
            }
        }
        progress.update(ScanMethod::Walk, 0, 0);
        let mut index = walk_scanner::scan(root, &volume, cancel, progress)?;
        index.finish(cancel)?;
        Ok(ScanOutcome {
            root_id: index.root_id,
            total_bytes: index.sizes[0],
            new_index: Some(index),
            method: ScanMethod::Walk,
            fallback_reason,
        })
    }

    pub fn cancel_scan(&self, drive: &str) -> Result<(), String> {
        let drive = drive_root(drive)?;
        if let Some(cancel) = self.active.lock().unwrap().get(&drive) {
            cancel.store(true, Relaxed);
        }
        Ok(())
    }

    pub fn cancel_all(&self) {
        for cancel in self.active.lock().unwrap().values() {
            cancel.store(true, Relaxed);
        }
    }

    pub fn evict_drive_index(&self, drive: &str) -> Result<(), String> {
        let drive = drive_root(drive)?;
        let active = self.active.lock().unwrap();
        if let Some(cancel) = active.get(&drive) {
            cancel.store(true, Relaxed);
        }
        self.indexes.write().unwrap().remove(&drive);
        Ok(())
    }

    pub fn get_storage_subtree(
        &self,
        drive: &str,
        node_id: u32,
        max_depth: Option<u8>,
        min_ratio: Option<f64>,
    ) -> Result<StorageSubtreeResponse, String> {
        self.get_storage_subtree_with_options(
            drive, node_id, max_depth, min_ratio, None, None, None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn get_storage_subtree_with_options(
        &self,
        drive: &str,
        node_id: u32,
        max_depth: Option<u8>,
        min_ratio: Option<f64>,
        max_nodes: Option<usize>,
        group_by: Option<StorageGroupBy>,
        filter_preset: Option<StorageFilterPreset>,
    ) -> Result<StorageSubtreeResponse, String> {
        let options = ViewOptions::new(max_depth, min_ratio, max_nodes, group_by, filter_preset)?;
        self.with_index(drive, |index| index.subtree(node_id, options))
    }

    pub fn rescan_folder(
        &self,
        drive: &str,
        node_id: u32,
    ) -> Result<StorageSubtreeResponse, String> {
        let drive = drive_root(drive)?;
        let cancel = self.begin(&drive)?;
        let result = actions::rescan_folder(self, &drive, node_id, &cancel);
        self.active.lock().unwrap().remove(&drive);
        result
    }

    pub fn get_bloat_summary(&self, drive: &str) -> Result<BloatSummary, String> {
        self.with_index(drive, |index| Ok(index.bloat_summary(query::now())))
    }

    pub fn search_storage(
        &self,
        drive: &str,
        root_id: u32,
        query: &str,
        limit: usize,
    ) -> Result<StorageSearchResponse, String> {
        self.with_index(drive, |index| index.search(root_id, query, limit))
    }

    fn with_index<T>(
        &self,
        drive: &str,
        f: impl FnOnce(&StorageIndex) -> Result<T, String>,
    ) -> Result<T, String> {
        let drive = drive_root(drive)?;
        let indexes = self.indexes.read().unwrap();
        f(indexes.get(&drive).ok_or("Scan this drive first.")?)
    }
}
