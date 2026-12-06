mod actions;
mod classifier;
mod mft_scanner;
mod walk_scanner;

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering::Relaxed};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use crate::contracts::{
    FileCategory, ScanMethod, StorageBreadcrumb, StorageNode, StorageScanEvent,
    StorageSubtreeResponse,
};

pub use actions::{move_to_recycle_bin, reveal_in_explorer};

const DEFAULT_DEPTH: u8 = 2;
const DEFAULT_RATIO: f64 = 0.004;
const VISIBLE_CHILDREN: usize = 60;
const SYNTHETIC_START: u32 = 1 << 31;
const GROUP_HISTORY: usize = 8192;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);

#[derive(Default)]
pub struct Storage {
    indexes: RwLock<HashMap<String, StorageIndex>>,
    active: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

static NEXT_NODE: AtomicU32 = AtomicU32::new(0);
static NEXT_GROUP: AtomicU32 = AtomicU32::new(SYNTHETIC_START);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
struct FileIdentity {
    volume: u64,
    id: u128,
}

struct NodeDetails {
    identity: FileIdentity,
    path_rule: Option<FileCategory>,
}

struct StorageIndex {
    nodes: Vec<StorageNode>,
    details: Vec<NodeDetails>,
    root_id: u32,
    total_drive_bytes: u64,
    groups: Mutex<Groups>,
}

#[derive(Clone, Copy)]
struct Group {
    id: u32,
    parent: u32,
    start: usize,
    count: usize,
    size: u64,
    files: u64,
}

#[derive(Default)]
struct Groups {
    by_id: HashMap<u32, Group>,
    by_start: HashMap<(u32, usize), u32>,
    insertion_order: VecDeque<u32>,
}

impl Groups {
    // `try_update` requires a newer compiler than the crate's Rust 1.88 baseline.
    #[allow(deprecated)]
    fn register(&mut self, group: Group) -> Result<Group, String> {
        let key = (group.parent, group.start);
        if let Some(id) = self.by_start.get(&key) {
            return Ok(self.by_id[id]);
        }
        let id = NEXT_GROUP
            .fetch_update(Relaxed, Relaxed, |id| id.checked_add(1))
            .map_err(|_| "Storage group IDs exhausted. Restart Privastica.".to_string())?;
        if self.by_id.len() >= GROUP_HISTORY
            && let Some(oldest) = self.insertion_order.pop_front()
            && let Some(group) = self.by_id.remove(&oldest)
        {
            self.by_start.remove(&(group.parent, group.start));
        }
        let group = Group { id, ..group };
        self.insertion_order.push_back(id);
        self.by_start.insert(key, id);
        self.by_id.insert(id, group);
        Ok(group)
    }
}

impl Group {
    fn node(self, parent: u32) -> StorageNode {
        StorageNode {
            id: self.id,
            parent_id: Some(parent),
            name: "Other / Small files".into(),
            is_dir: true,
            size_bytes: self.size,
            file_count: self.files,
            category: FileCategory::Other,
            children_ids: Vec::new(),
        }
    }
}

impl StorageIndex {
    fn new(root: &Path, total_drive_bytes: u64, identity: FileIdentity) -> Self {
        Self {
            nodes: vec![StorageNode {
                id: 0,
                parent_id: None,
                name: root.to_string_lossy().into_owned(),
                is_dir: true,
                size_bytes: 0,
                file_count: 0,
                category: FileCategory::Other,
                children_ids: Vec::new(),
            }],
            details: vec![NodeDetails {
                identity,
                path_rule: None,
            }],
            root_id: 0,
            total_drive_bytes,
            groups: Mutex::default(),
        }
    }

    fn add(
        &mut self,
        parent: u32,
        name: String,
        is_dir: bool,
        size: u64,
        identity: FileIdentity,
    ) -> u32 {
        let id = self.nodes.len() as u32;
        let path_rule = classifier::path_rule(
            &name,
            is_dir,
            self.details[parent as usize].path_rule.as_ref(),
        );
        let category = path_rule.clone().unwrap_or_else(|| {
            if is_dir {
                FileCategory::Other
            } else {
                classifier::file_category(&name)
            }
        });
        self.details.push(NodeDetails {
            identity,
            path_rule,
        });
        self.nodes.push(StorageNode {
            id,
            parent_id: Some(parent),
            name,
            is_dir,
            size_bytes: size,
            file_count: u64::from(!is_dir),
            category,
            children_ids: Vec::new(),
        });
        self.nodes[parent as usize].children_ids.push(id);
        id
    }

    #[allow(deprecated)]
    fn finish(&mut self, cancel: &AtomicBool) -> Result<(), String> {
        for offset in (0..self.nodes.len()).rev() {
            if offset % 4096 == 0 {
                check_cancel(cancel)?;
            }
            if self.nodes[offset].is_dir {
                let (parents, children) = self.nodes.split_at_mut(offset + 1);
                let parent = &mut parents[offset];
                for &child in &parent.children_ids {
                    let child = &children[child as usize - offset - 1];
                    parent.size_bytes = parent.size_bytes.saturating_add(child.size_bytes);
                    parent.file_count = parent.file_count.saturating_add(child.file_count);
                }
                parent.children_ids.sort_unstable_by_key(|&child| {
                    let node = &children[child as usize - offset - 1];
                    (std::cmp::Reverse(node.size_bytes), node.id)
                });
                if self.details[offset].path_rule.is_none()
                    && let Some(&first) = parent.children_ids.first()
                {
                    parent.category = children[first as usize - offset - 1].category.clone();
                }
            }
        }
        check_cancel(cancel)?;
        let count = u32::try_from(self.nodes.len())
            .map_err(|_| "This drive has too many files for the storage index.".to_string())?;
        self.root_id = NEXT_NODE
            .fetch_update(Relaxed, Relaxed, |id| {
                id.checked_add(count).filter(|&end| end <= SYNTHETIC_START)
            })
            .map_err(|_| "Storage node IDs exhausted. Restart Privastica.".to_string())?;
        for node in &mut self.nodes {
            node.id += self.root_id;
            node.parent_id = node.parent_id.map(|parent| parent + self.root_id);
            for child in &mut node.children_ids {
                *child += self.root_id;
            }
        }
        Ok(())
    }

    fn offset(&self, id: u32) -> Option<usize> {
        let offset = id.checked_sub(self.root_id)? as usize;
        let node = self.nodes.get(offset)?;
        (node.parent_id.is_some() || id == self.root_id).then_some(offset)
    }

    fn node(&self, id: u32) -> Result<&StorageNode, String> {
        self.offset(id)
            .map(|offset| &self.nodes[offset])
            .ok_or_else(|| "Storage item is no longer available. Refresh the scan.".into())
    }

    fn subtree(&self, id: u32, depth: u8, ratio: f64) -> Result<StorageSubtreeResponse, String> {
        let mut groups = self.groups.lock().unwrap();
        let group = if id >= SYNTHETIC_START {
            Some(
                *groups
                    .by_id
                    .get(&id)
                    .ok_or("This group has expired. Return to its folder.")?,
            )
        } else {
            None
        };
        let mut ancestor = Some(group.map_or(id, |group| group.parent));
        let mut breadcrumb = Vec::new();
        while let Some(ancestor_id) = ancestor {
            let node = self.node(ancestor_id)?;
            breadcrumb.push(StorageBreadcrumb {
                id: node.id,
                name: node.name.clone(),
                size_bytes: node.size_bytes,
            });
            ancestor = node.parent_id;
        }
        breadcrumb.reverse();
        let root = match group {
            Some(group) => {
                let node = group.node(group.parent);
                breadcrumb.push(StorageBreadcrumb {
                    id: node.id,
                    name: node.name.clone(),
                    size_bytes: node.size_bytes,
                });
                node
            }
            None => self.node(id)?.clone_without_children(),
        };
        let threshold = root.size_bytes as f64 * ratio;
        let mut nodes = Vec::new();
        self.slice(root, group, depth, threshold, &mut groups, &mut nodes)?;
        Ok(StorageSubtreeResponse {
            root_id: id,
            breadcrumb,
            nodes,
            total_drive_bytes: self.total_drive_bytes,
        })
    }

    fn slice(
        &self,
        mut node: StorageNode,
        group: Option<Group>,
        depth: u8,
        threshold: f64,
        groups: &mut Groups,
        nodes: &mut Vec<StorageNode>,
    ) -> Result<(), String> {
        let mut visible = Vec::new();
        if depth > 0 && node.is_dir {
            let backing = self.node(group.map_or(node.id, |group| group.parent))?;
            let start = group.map_or(0, |group| group.start);
            let children = &backing.children_ids[start..];
            let mut omitted = Group {
                id: 0,
                parent: backing.id,
                start,
                count: children.len(),
                size: node.size_bytes,
                files: node.file_count,
            };
            for (position, &id) in children.iter().take(VISIBLE_CHILDREN).enumerate() {
                let child = self.node(id)?;
                if (child.size_bytes as f64) < threshold && !(group.is_some() && position == 0) {
                    break;
                }
                omitted.start += 1;
                omitted.count -= 1;
                omitted.size = omitted.size.saturating_sub(child.size_bytes);
                omitted.files = omitted.files.saturating_sub(child.file_count);
                node.children_ids.push(child.id);
                let mut child = child.clone_without_children();
                child.parent_id = Some(node.id);
                visible.push(child);
            }
            if omitted.count != 0 {
                let omitted = groups.register(omitted)?.node(node.id);
                node.children_ids.push(omitted.id);
                visible.push(omitted);
            }
        }
        nodes.push(node);
        for child in visible {
            if child.id >= SYNTHETIC_START {
                nodes.push(child);
            } else {
                self.slice(child, None, depth - 1, threshold, groups, nodes)?;
            }
        }
        Ok(())
    }
}

trait CloneWithoutChildren {
    fn clone_without_children(&self) -> Self;
}

impl CloneWithoutChildren for StorageNode {
    fn clone_without_children(&self) -> Self {
        Self {
            id: self.id,
            parent_id: self.parent_id,
            name: self.name.clone(),
            is_dir: self.is_dir,
            size_bytes: self.size_bytes,
            file_count: self.file_count,
            category: self.category.clone(),
            children_ids: Vec::new(),
        }
    }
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

impl Storage {
    pub fn scan_drive(
        self: &Arc<Self>,
        drive: &str,
        on_event: impl Fn(StorageScanEvent) -> bool + Send + 'static,
    ) -> Result<(), String> {
        let drive = drive_root(drive)?;
        let runtime = tokio::runtime::Handle::try_current()
            .map_err(|_| "Storage scanning requires a Tokio runtime.".to_string())?;
        let cancel = Arc::new(AtomicBool::new(false));
        {
            let mut active = self.active.lock().unwrap();
            if active.contains_key(&drive) {
                return Err("This drive is already being scanned.".into());
            }
            active.insert(drive.clone(), cancel.clone());
        }
        let storage = self.clone();
        let start = Instant::now();
        runtime.spawn(async move {
        let progress = Arc::new(ScanProgress::default());
        let worker_progress = progress.clone();
        let worker_cancel = cancel.clone();
        let root = PathBuf::from(&drive);
        let mut worker = tokio::task::spawn_blocking(move || {
            let (mut index, method) = scan(&root, &worker_cancel, &worker_progress)?;
            index.finish(&worker_cancel)?;
            Ok::<_, String>((index, method))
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
        let outcome = check_cancel(&cancel).and(outcome);
        let event = match outcome {
            Ok((index, method)) => {
                let event = StorageScanEvent::Complete {
                    root_id: index.root_id,
                    total_bytes: index.nodes[0].size_bytes,
                    duration_ms: start.elapsed().as_millis() as u64,
                    method,
                };
                storage.indexes.write().unwrap().insert(drive.clone(), index);
                event
            }
            Err(message) => StorageScanEvent::Error { message },
        };
        active.remove(&drive);
        drop(active);
        on_event(event);
    });
        Ok(())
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

    pub fn get_storage_subtree(
        &self,
        drive: &str,
        node_id: u32,
        max_depth: Option<u8>,
        min_ratio: Option<f64>,
    ) -> Result<StorageSubtreeResponse, String> {
        let drive = drive_root(drive)?;
        let depth = max_depth.unwrap_or(DEFAULT_DEPTH).min(DEFAULT_DEPTH);
        let ratio = min_ratio.unwrap_or(DEFAULT_RATIO);
        if !ratio.is_finite() || !(0.0..=1.0).contains(&ratio) {
            return Err("Storage minimum size ratio must be between 0 and 1.".into());
        }
        self.indexes
            .read()
            .unwrap()
            .get(&drive)
            .ok_or("Scan this drive first.")?
            .subtree(node_id, depth, ratio)
    }
}

fn scan(
    root: &Path,
    cancel: &Arc<AtomicBool>,
    progress: &ScanProgress,
) -> Result<(StorageIndex, ScanMethod), String> {
    check_cancel(cancel)?;
    let volume = walk_scanner::volume(root)?;
    if volume.is_ntfs && crate::telemetry::capabilities::is_elevated() {
        progress.update(ScanMethod::Mft, 0, 0);
        if let Ok(index) = mft_scanner::scan(root, &volume, cancel, progress) {
            return Ok((index, ScanMethod::Mft));
        }
        check_cancel(cancel)?;
    }
    progress.update(ScanMethod::Walk, 0, 0);
    walk_scanner::scan(root, &volume, cancel, progress).map(|index| (index, ScanMethod::Walk))
}
