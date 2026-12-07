mod actions;
mod arena;
mod cache;
mod classifier;
mod mft_scanner;
mod query;
mod usn_sync;
mod walk_scanner;

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::contracts::{
    BloatSummary, CachedDriveSummary, ScanMethod, StorageFilterPreset, StorageGroupBy,
    StorageScanEvent, StorageSearchResponse, StorageSubtreeResponse,
};
use arena::{ScanMeta, StorageIndex};
use query::ViewOptions;

pub use actions::{move_many_to_recycle_bin, move_to_recycle_bin, reveal_in_explorer};

const SYNTHETIC_START: u32 = 1 << 31;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);

#[derive(Default)]
pub struct Storage {
    indexes: RwLock<HashMap<String, StorageIndex>>,
    active: Mutex<HashMap<String, Arc<AtomicBool>>>,
    cache_dir: Option<PathBuf>,
}

pub(super) fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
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
    pub fn with_cache_dir(cache_dir: PathBuf) -> Self {
        Self {
            indexes: RwLock::default(),
            active: Mutex::default(),
            cache_dir: Some(cache_dir),
        }
    }

    pub(super) fn persist_drive(&self, drive: &str) {
        let Some(dir) = &self.cache_dir else {
            return;
        };
        let indexes = self.indexes.read().unwrap();
        if let Some(index) = indexes.get(drive)
            && let Err(err) = cache::save(dir, drive, index)
        {
            eprintln!("Failed to persist storage cache for {drive}: {err}");
        }
    }

    fn summary_for(drive: &str, index: &StorageIndex) -> CachedDriveSummary {
        CachedDriveSummary {
            drive: drive.to_owned(),
            root_id: index.root_id,
            total_bytes: index.sizes.first().copied().unwrap_or(0),
            duration_ms: index.meta.duration_ms,
            method: index.meta.method.clone(),
            scanned_at_unix: index.meta.scanned_at_unix,
            fallback_reason: index.meta.fallback_reason.clone(),
        }
    }

    pub fn list_cached_drives(&self) -> Vec<CachedDriveSummary> {
        let mut by_drive: BTreeMap<String, CachedDriveSummary> = self
            .cache_dir
            .as_deref()
            .map(cache::list_headers)
            .unwrap_or_default()
            .into_iter()
            .map(|summary| (summary.drive.clone(), summary))
            .collect();
        let indexes = self.indexes.read().unwrap();
        for (drive, index) in indexes.iter() {
            by_drive.insert(drive.clone(), Self::summary_for(drive, index));
        }
        by_drive.into_values().collect()
    }

    pub fn load_cached_drive(&self, drive: &str) -> Result<CachedDriveSummary, String> {
        let drive = drive_root(drive)?;
        if let Some(index) = self.indexes.read().unwrap().get(&drive) {
            return Ok(Self::summary_for(&drive, index));
        }
        let dir = self
            .cache_dir
            .as_deref()
            .ok_or("Persistent storage cache is not configured.")?;
        let (summary, index) = cache::load(dir, &drive)?;
        let mut indexes = self.indexes.write().unwrap();
        if let Some(existing) = indexes.get(&drive) {
            return Ok(Self::summary_for(&drive, existing));
        }
        indexes.insert(drive, index);
        Ok(summary)
    }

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
            let event = match check_cancel(&cancel).and(outcome) {
                Ok(outcome) => {
                    let duration_ms = start.elapsed().as_millis() as u64;
                    let meta = ScanMeta {
                        duration_ms,
                        method: outcome.method.clone(),
                        scanned_at_unix: now_unix(),
                        fallback_reason: outcome.fallback_reason.clone(),
                    };
                    {
                        let mut indexes = storage.indexes.write().unwrap();
                        if let Some(mut index) = outcome.new_index {
                            index.meta = meta;
                            indexes.insert(drive.clone(), index);
                        } else if let Some(existing) = indexes.get_mut(&drive) {
                            existing.meta = meta;
                        }
                    }
                    let persist_storage = storage.clone();
                    let persist_drive = drive.clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        persist_storage.persist_drive(&persist_drive);
                    })
                    .await;
                    StorageScanEvent::Complete {
                        root_id: outcome.root_id,
                        total_bytes: outcome.total_bytes,
                        duration_ms,
                        method: outcome.method,
                        fallback_reason: outcome.fallback_reason,
                    }
                }
                Err(message) => StorageScanEvent::Error { message },
            };
            storage.active.lock().unwrap().remove(&drive);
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
                let drive_key = root.to_string_lossy();
                if !self.indexes.read().unwrap().contains_key(drive_key.as_ref()) {
                    let _ = self.load_cached_drive(drive_key.as_ref());
                }
                let mut indexes = self.indexes.write().unwrap();
                if let Some(index) = indexes.get_mut(drive_key.as_ref())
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

    pub fn has_active_scan(&self) -> bool {
        !self.active.lock().unwrap().is_empty()
    }

    pub fn evict_all_idle(&self) -> usize {
        let active = self.active.lock().unwrap();
        let mut indexes = self.indexes.write().unwrap();
        let before = indexes.len();
        indexes.retain(|drive, _| active.contains_key(drive));
        indexes.shrink_to_fit();
        before.saturating_sub(indexes.len())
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contracts::FileCategory;

    pub(super) const IDENTITY: FileIdentity = FileIdentity { volume: 0, id: 0 };

    #[test]
    fn aggregates_sizes_file_counts_and_categories_in_descending_order() {
        let mut index = StorageIndex::new(Path::new("C:\\"), 1000, IDENTITY);
        let photos = index.add(0, "Photos", true, 0, 0).unwrap();
        let documents = index.add(0, "notes.md", false, 30, 0).unwrap();
        index.add(photos, "a.jpg", false, 100, 0).unwrap();
        index.add(photos, "b.jpg", false, 40, 0).unwrap();
        index.finish(&AtomicBool::new(false)).unwrap();
        assert_eq!((index.sizes[0], index.file_count(0)), (170, 3));
        assert_eq!(index.category(0), FileCategory::Media);
        assert_eq!(index.children(0), [photos, documents]);
    }

    #[test]
    fn refuses_paths_and_handles_cancellation() {
        assert_eq!(drive_root("d:/").unwrap(), "D:\\");
        assert!(drive_root("C:\\Users").is_err());
        assert!(check_cancel(&AtomicBool::new(true)).is_err());
    }

    #[test]
    fn eviction_cancels_inflight_scan_and_removes_the_index() {
        let storage = Storage::default();
        let index = StorageIndex::new(Path::new("C:\\"), 0, IDENTITY);
        storage
            .indexes
            .write()
            .unwrap()
            .insert("C:\\".into(), index);
        let cancel = storage.begin("C:\\").unwrap();
        storage.evict_drive_index("c:").unwrap();
        assert!(check_cancel(&cancel).is_err());
        assert!(storage.get_bloat_summary("C").is_err());
    }

    #[test]
    fn idle_eviction_clears_inactive_indexes_and_preserves_active_scans() {
        let storage = Storage::default();
        storage.indexes.write().unwrap().insert(
            "C:\\".into(),
            StorageIndex::new(Path::new("C:\\"), 0, IDENTITY),
        );
        storage.indexes.write().unwrap().insert(
            "D:\\".into(),
            StorageIndex::new(Path::new("D:\\"), 0, IDENTITY),
        );
        let _active_d = storage.begin("D:\\").unwrap();
        assert!(storage.has_active_scan());
        assert_eq!(storage.evict_all_idle(), 1);
        assert!(storage.get_bloat_summary("C").is_err());
        assert!(storage.get_bloat_summary("D").is_ok());
    }

    #[test]
    fn persistent_cache_survives_idle_ram_eviction_and_reloads_on_demand() {
        let dir = std::env::temp_dir().join(format!(
            "privastica-storage-evict-reload-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);

        let storage = Storage::with_cache_dir(dir.clone());
        let mut index = StorageIndex::new(Path::new("C:\\"), 2000, IDENTITY);
        let folder = index.add(0, "Games", true, 0, 1_700_000_000).unwrap();
        index
            .add(folder, "big.pak", false, 1024, 1_700_000_050)
            .unwrap();
        index.finish(&AtomicBool::new(false)).unwrap();
        index.meta = ScanMeta {
            duration_ms: 250,
            method: ScanMethod::Mft,
            scanned_at_unix: 1_770_000_123,
            fallback_reason: None,
        };
        storage
            .indexes
            .write()
            .unwrap()
            .insert("C:\\".into(), index);
        storage.persist_drive("C:\\");

        assert_eq!(storage.evict_all_idle(), 1);
        assert!(storage.get_bloat_summary("C:\\").is_err());

        let cached = storage.list_cached_drives();
        assert_eq!(cached.len(), 1);
        assert_eq!(cached[0].drive, "C:\\");
        assert_eq!(cached[0].total_bytes, 1024);

        let loaded = storage.load_cached_drive("C:\\").unwrap();
        assert_eq!(loaded.total_bytes, 1024);
        assert_eq!(loaded.scanned_at_unix, 1_770_000_123);
        let view = storage
            .get_storage_subtree("C:\\", loaded.root_id, Some(2), Some(0.0))
            .unwrap();
        assert_eq!(view.root_id, loaded.root_id);
        assert!(storage.get_bloat_summary("C:\\").is_ok());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[ignore = "reads the local C: drive and constructs a million-node synthetic index"]
    fn storage_benchmark() {
        let storage = Storage::default();
        let start = Instant::now();
        let outcome = storage
            .scan(
                Path::new("C:\\"),
                true,
                &AtomicBool::new(false),
                &ScanProgress::default(),
            )
            .unwrap();
        let index = outcome.new_index.unwrap();
        println!(
            "C: {:?}, {:?}, {} nodes, {} retained bytes",
            outcome.method,
            start.elapsed(),
            index.len(),
            index.retained_bytes()
        );

        let mut index = StorageIndex::new(Path::new("C:\\"), 0, IDENTITY);
        for dir in 0..1000 {
            let parent = index
                .add(0, &format!("directory-{dir}"), true, 0, 0)
                .unwrap();
            for file in 0..1000 {
                index
                    .add(parent, &format!("asset{file}.bin"), false, 4096, 0)
                    .unwrap();
            }
        }
        index.finish(&AtomicBool::new(false)).unwrap();
        println!("Synthetic index retained {} bytes", index.retained_bytes());
        let start = Instant::now();
        assert!(
            index
                .search(index.root_id, "missing", 20)
                .unwrap()
                .hits
                .is_empty()
        );
        println!("Synthetic no-hit search took {:?}", start.elapsed());
    }
}
