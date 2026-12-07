use std::cmp::Reverse;
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::atomic::{AtomicU32, Ordering::Relaxed};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::contracts::{
    BloatBucket, BloatSummary, FileCategory, StorageBreadcrumb, StorageFilterPreset as Filter,
    StorageGroupBy as Mode, StorageNode, StorageSearchHit, StorageSearchResponse,
    StorageSubtreeResponse,
};

use super::arena::CATEGORIES;
use super::{SYNTHETIC_START, StorageIndex};

const DEFAULT_DEPTH: u8 = 2;
const DEFAULT_RATIO: f64 = 0.004;
const DEFAULT_NODES: usize = 320;
const VISIBLE_CHILDREN: usize = 60;
const GROUP_HISTORY: usize = 8192;
const DAY: u32 = 86_400;
const TOP_BLOAT: usize = 15;
static NEXT_GROUP: AtomicU32 = AtomicU32::new(SYNTHETIC_START);

#[derive(Clone, Copy)]
pub(super) struct ViewOptions {
    depth: u8,
    ratio: f64,
    budget: usize,
    mode: Mode,
    filter: Filter,
}

impl Default for ViewOptions {
    fn default() -> Self {
        Self {
            depth: DEFAULT_DEPTH,
            ratio: DEFAULT_RATIO,
            budget: DEFAULT_NODES,
            mode: Mode::Folders,
            filter: Filter::All,
        }
    }
}

impl ViewOptions {
    pub(super) fn new(
        depth: Option<u8>,
        ratio: Option<f64>,
        budget: Option<usize>,
        mode: Option<Mode>,
        filter: Option<Filter>,
    ) -> Result<Self, String> {
        let ratio = ratio.unwrap_or(DEFAULT_RATIO);
        if !ratio.is_finite() || !(0.0..=1.0).contains(&ratio) {
            return Err("Storage minimum size ratio must be between 0 and 1.".into());
        }
        Ok(Self {
            depth: depth.unwrap_or(DEFAULT_DEPTH).clamp(1, 3),
            ratio,
            budget: budget.unwrap_or(DEFAULT_NODES).max(1),
            mode: mode.unwrap_or_default(),
            filter: filter.unwrap_or_default(),
        })
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Hash)]
struct Scope {
    parent: u32,
    // Omitted siblings begin after the last child shown in the prior view.
    after: Option<u32>,
    filter: Filter,
}

#[derive(Clone, Debug, Eq, PartialEq, Hash)]
enum Selection {
    Folders,
    Metric {
        mode: Mode,
        key: Option<String>,
        except: Vec<String>,
        skip: usize,
    },
}

#[derive(Clone, Debug, Eq, PartialEq, Hash)]
struct Group {
    scope: Scope,
    selection: Selection,
}

#[derive(Default)]
pub(super) struct Groups {
    by_id: HashMap<u32, Group>,
    ids: HashMap<Group, u32>,
    order: VecDeque<u32>,
}

impl Groups {
    fn register(&mut self, group: Group) -> Result<u32, String> {
        if let Some(&id) = self.ids.get(&group) {
            return Ok(id);
        }
        #[allow(deprecated)]
        let id = NEXT_GROUP
            .fetch_update(Relaxed, Relaxed, |id| id.checked_add(1))
            .map_err(|_| "Storage group IDs exhausted. Restart Privastica.".to_string())?;
        if self.by_id.len() >= GROUP_HISTORY
            && let Some(oldest) = self.order.pop_front()
            && let Some(group) = self.by_id.remove(&oldest)
        {
            self.ids.remove(&group);
        }
        self.ids.insert(group.clone(), id);
        self.by_id.insert(id, group);
        self.order.push_back(id);
        Ok(id)
    }

    fn get(&self, id: u32) -> Result<&Group, String> {
        self.by_id
            .get(&id)
            .ok_or_else(|| "This group has expired. Return to its folder.".into())
    }
}

#[derive(Default, Clone, Copy)]
struct Totals {
    bytes: u64,
    files: u64,
}

impl Totals {
    fn add(&mut self, value: Self) {
        self.bytes = self.bytes.saturating_add(value.bytes);
        self.files = self.files.saturating_add(value.files);
    }
}

struct View<'a> {
    index: &'a StorageIndex,
    filtered: Option<HashMap<u32, Totals>>,
    now: u32,
}

impl View<'_> {
    fn totals(&self, node: u32) -> Totals {
        match &self.filtered {
            Some(filtered) => filtered.get(&node).copied().unwrap_or_default(),
            None => Totals {
                bytes: self.index.sizes[node as usize],
                files: self.index.file_count(node).into(),
            },
        }
    }

    fn children(&self, node: u32) -> Vec<u32> {
        let mut children = self.index.children(node).to_vec();
        if let Some(filtered) = &self.filtered {
            children.retain(|node| filtered.contains_key(node));
            children.sort_unstable_by_key(|&child| (Reverse(self.totals(child).bytes), child));
        }
        children
    }

    fn node(&self, slot: u32) -> StorageNode {
        let mut node = self.index.node(slot);
        let totals = self.totals(slot);
        node.size_bytes = totals.bytes;
        node.file_count = totals.files;
        node
    }

    fn scope_children(&self, scope: &Scope) -> Vec<u32> {
        let mut children = self.children(scope.parent);
        if let Some(after) = scope.after {
            if let Some(position) = children.iter().position(|&child| child == after) {
                children.drain(..=position);
            } else {
                children.clear();
            }
        }
        children
    }
}

fn group_node(
    id: u32,
    parent: u32,
    name: String,
    totals: Totals,
    category: FileCategory,
) -> StorageNode {
    StorageNode {
        id,
        parent_id: Some(parent),
        name,
        is_dir: true,
        size_bytes: totals.bytes,
        file_count: totals.files,
        category,
        children_ids: Vec::new(),
        modified_unix: None,
    }
}

impl StorageIndex {
    pub(super) fn subtree(
        &self,
        id: u32,
        options: ViewOptions,
    ) -> Result<StorageSubtreeResponse, String> {
        let mut groups = self.groups.lock().unwrap();
        let group = (id >= SYNTHETIC_START)
            .then(|| groups.get(id).cloned())
            .transpose()?;
        let scope = match &group {
            Some(group) => group.scope.clone(),
            None => Scope {
                parent: self.slot(id)?,
                after: None,
                filter: options.filter,
            },
        };
        let mut breadcrumb: Vec<_> = self
            .ancestors(scope.parent)
            .map(|node| StorageBreadcrumb {
                id: self.root_id + node,
                name: self.name(node).into(),
                size_bytes: self.sizes[node as usize],
            })
            .collect();
        breadcrumb.reverse();

        let now = now();
        let view = View {
            index: self,
            filtered: self.filtered(scope.parent, scope.filter, now),
            now,
        };
        let mut category_totals: BTreeMap<_, _> = CATEGORIES
            .into_iter()
            .map(|category| (category, 0u64))
            .collect();
        let root_slots = if scope.after.is_some() {
            view.scope_children(&scope)
        } else {
            vec![scope.parent]
        };
        let files = self.files(root_slots.iter().copied(), view.filtered.as_ref());
        let mut nodes = Vec::new();
        if let Some(Group {
            selection:
                Selection::Metric {
                    mode,
                    key,
                    except,
                    skip,
                },
            ..
        }) = &group
        {
            let mut matching: Vec<_> = files
                .filter(|&file| {
                    let label = self.metric(*mode, file, now);
                    key.as_ref()
                        .map_or_else(|| !except.contains(&label), |key| *key == label)
                })
                .collect();
            matching.sort_unstable_by_key(|&file| (Reverse(self.sizes[file as usize]), file));
            let matching = matching.get(*skip..).unwrap_or_default();
            let mut totals = Totals::default();
            for &node in matching {
                let value = view.totals(node);
                totals.add(value);
                let sum = category_totals.get_mut(&self.category(node)).unwrap();
                *sum = sum.saturating_add(value.bytes);
            }
            let name = key.clone().unwrap_or_else(|| "Other / Small files".into());
            let mut root = group_node(
                id,
                self.root_id + scope.parent,
                name,
                totals,
                FileCategory::Other,
            );
            let budget = options.budget.saturating_sub(1);
            let take = if budget > 1 && matching.len() > budget.min(VISIBLE_CHILDREN) {
                budget.min(VISIBLE_CHILDREN + 1) - 1
            } else {
                budget.min(matching.len())
            };
            for &slot in &matching[..take] {
                let mut node = view.node(slot);
                node.parent_id = Some(id);
                root.children_ids.push(node.id);
                nodes.push(node);
            }
            if take > 0 && take < matching.len() && nodes.len() < budget {
                let tail = Group {
                    scope: scope.clone(),
                    selection: Selection::Metric {
                        mode: *mode,
                        key: key.clone(),
                        except: except.clone(),
                        skip: skip + take,
                    },
                };
                let tail_id = groups.register(tail)?;
                let mut tail_totals = Totals::default();
                for &slot in &matching[take..] {
                    tail_totals.add(view.totals(slot));
                }
                root.children_ids.push(tail_id);
                nodes.push(group_node(
                    tail_id,
                    id,
                    "Other / Small files".into(),
                    tail_totals,
                    FileCategory::Other,
                ));
            }
            nodes.insert(0, root);
        } else if group.is_none() && options.mode != Mode::Folders && self.is_dir(scope.parent) {
            let mut buckets = HashMap::<String, (Totals, FileCategory)>::new();
            for slot in files {
                let value = view.totals(slot);
                let category = self.category(slot);
                let sum = category_totals.get_mut(&category).unwrap();
                *sum = sum.saturating_add(value.bytes);
                let bucket = buckets
                    .entry(self.metric(options.mode, slot, view.now))
                    .or_insert((
                        Totals::default(),
                        if options.mode == Mode::Category {
                            category
                        } else {
                            FileCategory::Other
                        },
                    ));
                bucket.0.add(value);
            }
            let mut root = view.node(scope.parent);
            let mut buckets: Vec<_> = buckets.into_iter().collect();
            buckets.sort_unstable_by(|(a, (a_sum, _)), (b, (b_sum, _))| {
                (Reverse(a_sum.bytes), a).cmp(&(Reverse(b_sum.bytes), b))
            });
            let budget = options.budget.saturating_sub(1);
            let shown = buckets.len().min(if buckets.len() > budget {
                budget.saturating_sub(1)
            } else {
                budget
            });
            let mut visible = Vec::new();
            let mut rest = Totals::default();
            for (position, (key, (totals, category))) in buckets.into_iter().enumerate() {
                if position >= shown {
                    rest.add(totals);
                    continue;
                }
                visible.push(key.clone());
                let metric = Group {
                    scope: scope.clone(),
                    selection: Selection::Metric {
                        mode: options.mode,
                        key: Some(key.clone()),
                        except: Vec::new(),
                        skip: 0,
                    },
                };
                let child = groups.register(metric)?;
                root.children_ids.push(child);
                nodes.push(group_node(child, id, key, totals, category));
            }
            if budget > shown && (rest.files != 0 || rest.bytes != 0) {
                let rest_group = Group {
                    scope: scope.clone(),
                    selection: Selection::Metric {
                        mode: options.mode,
                        key: None,
                        except: visible,
                        skip: 0,
                    },
                };
                let child = groups.register(rest_group)?;
                root.children_ids.push(child);
                nodes.push(group_node(
                    child,
                    id,
                    "Other / Small files".into(),
                    rest,
                    FileCategory::Other,
                ));
            }
            nodes.insert(0, root);
        } else {
            for slot in files {
                let sum = category_totals.get_mut(&self.category(slot)).unwrap();
                *sum = sum.saturating_add(self.sizes[slot as usize]);
            }
            let root = if group.is_some() {
                let mut totals = Totals::default();
                for &slot in &root_slots {
                    totals.add(view.totals(slot));
                }
                group_node(
                    id,
                    self.root_id + scope.parent,
                    "Other / Small files".into(),
                    totals,
                    FileCategory::Other,
                )
            } else {
                view.node(scope.parent)
            };
            let threshold = root.size_bytes as f64 * options.ratio;
            let mut slice = FolderSlice {
                view: &view,
                groups: &mut groups,
                threshold,
                filter: scope.filter,
                nodes: &mut nodes,
            };
            slice.push(
                root,
                scope.parent,
                scope.after,
                options.depth,
                options.budget,
            )?;
        }

        let root = &nodes[0];
        let entry = StorageBreadcrumb {
            id: root.id,
            name: root.name.clone(),
            size_bytes: root.size_bytes,
        };
        if group.is_some() {
            breadcrumb.push(entry);
        } else {
            *breadcrumb.last_mut().unwrap() = entry;
        }
        Ok(StorageSubtreeResponse {
            root_id: id,
            breadcrumb,
            nodes,
            total_drive_bytes: self.total_drive_bytes,
            category_totals,
        })
    }

    fn files<'a>(
        &'a self,
        roots: impl IntoIterator<Item = u32>,
        filter: Option<&'a HashMap<u32, Totals>>,
    ) -> impl Iterator<Item = u32> + 'a {
        let mut stack: Vec<_> = roots.into_iter().collect();
        std::iter::from_fn(move || {
            while let Some(node) = stack.pop() {
                if filter.is_some_and(|filter| !filter.contains_key(&node)) {
                    continue;
                }
                if self.is_dir(node) {
                    stack.extend_from_slice(self.children(node));
                } else {
                    return Some(node);
                }
            }
            None
        })
    }

    fn filtered(&self, root: u32, filter: Filter, now: u32) -> Option<HashMap<u32, Totals>> {
        if filter == Filter::All {
            return None;
        }
        let mut totals = HashMap::<u32, Totals>::new();
        let covered = self
            .ancestors(root)
            .skip(1)
            .any(|parent| self.bloat_match(parent, filter, now));
        let mut stack = vec![(root, covered)];
        while let Some((node, covered)) = stack.pop() {
            let selected = covered || self.bloat_match(node, filter, now);
            if self.is_dir(node) {
                stack.extend(self.children(node).iter().map(|&child| (child, selected)));
                if selected {
                    totals.entry(node).or_default();
                }
            } else if selected {
                let value = Totals {
                    bytes: self.sizes[node as usize],
                    files: 1,
                };
                for ancestor in self.ancestors(node) {
                    totals.entry(ancestor).or_default().add(value);
                    if ancestor == root {
                        break;
                    }
                }
            }
        }
        // Empty selected folders still need a visible chain to the requested root.
        let empty: Vec<_> = totals
            .iter()
            .filter_map(|(&node, value)| (value.files == 0).then_some(node))
            .collect();
        for node in empty {
            for ancestor in self.ancestors(node) {
                totals.entry(ancestor).or_default();
                if ancestor == root {
                    break;
                }
            }
        }
        Some(totals)
    }

    fn metric(&self, mode: Mode, file: u32, now: u32) -> String {
        match mode {
            Mode::Category => classifier_label(self.category(file)).into(),
            Mode::Extension => super::classifier::extension(self.name(file)).map_or_else(
                || "No extension".into(),
                |ext| format!(".{}", ext.to_lowercase()),
            ),
            Mode::Age => {
                let time = self.modified_unix[file as usize];
                if time == 0 {
                    return "Unknown".into();
                }
                match now.saturating_sub(time) / DAY {
                    0..=6 => "< 7d",
                    7..=29 => "7–30d",
                    30..=179 => "1–6mo",
                    180..=365 => "6–12mo",
                    _ => "> 1yr",
                }
                .into()
            }
            Mode::Folders => unreachable!(),
        }
    }

    fn bloat_match(&self, node: u32, filter: Filter, now: u32) -> bool {
        let size = self.sizes[node as usize];
        let is_dir = self.is_dir(node);
        let name = self.name(node);
        match filter {
            Filter::All => true,
            Filter::DevCaches => {
                is_dir
                    && (super::classifier::dev_cache(name)
                        || (super::classifier::project_output(name)
                            && self.ancestors(node).skip(1).any(|parent| {
                                self.children(parent).iter().any(|&marker| {
                                    super::classifier::project_marker(self.name(marker))
                                })
                            })))
            }
            Filter::TempCaches => super::classifier::temp_cache(name, is_dir),
            Filter::Large1Gb => !is_dir && size >= 1024 * 1024 * 1024,
            Filter::Stale6Mo => {
                let modified = self.modified_unix[node as usize];
                !is_dir
                    && size >= 50 * 1024 * 1024
                    && modified != 0
                    && now.saturating_sub(modified) > 180 * DAY
            }
        }
    }

    pub(super) fn bloat_summary(&self, now: u32) -> BloatSummary {
        let mut buckets: [(Totals, Vec<u32>); 4] = Default::default();
        let mut stack = vec![(0, [false; 2])];
        while let Some((node, mut covered)) = stack.pop() {
            for (position, filter) in [
                Filter::DevCaches,
                Filter::TempCaches,
                Filter::Large1Gb,
                Filter::Stale6Mo,
            ]
            .into_iter()
            .enumerate()
            {
                if covered.get(position).copied().unwrap_or(false)
                    || !self.bloat_match(node, filter, now)
                {
                    continue;
                }
                let (totals, top) = &mut buckets[position];
                totals.add(Totals {
                    bytes: self.sizes[node as usize],
                    files: 1,
                });
                let key = |id| (Reverse(self.sizes[id as usize]), id);
                let position_in_top = top.partition_point(|&id| key(id) <= key(node));
                if position_in_top < TOP_BLOAT {
                    top.insert(position_in_top, node);
                    top.truncate(TOP_BLOAT);
                }
                if let Some(covered) = covered.get_mut(position) {
                    *covered = true;
                }
            }
            stack.extend(self.children(node).iter().map(|&child| (child, covered)));
        }
        let [dev_caches, temp_caches, large_files, stale_files] =
            buckets.map(|(totals, top)| BloatBucket {
                total_bytes: totals.bytes,
                item_count: totals.files,
                top_nodes: top.into_iter().map(|id| self.node(id)).collect(),
            });
        BloatSummary {
            dev_caches,
            temp_caches,
            large_files,
            stale_files,
        }
    }

    pub(super) fn search(
        &self,
        root_id: u32,
        query: &str,
        limit: usize,
    ) -> Result<StorageSearchResponse, String> {
        use rayon::prelude::*;

        let root = self.slot(root_id)?;
        let query = query.trim().to_lowercase();
        if query.is_empty() || limit == 0 {
            return Ok(StorageSearchResponse::default());
        }
        let limit = limit.min(1000);
        let query_is_ascii = query.is_ascii();
        let needle = query.as_bytes();
        let first = needle[0];
        let first_upper = first.to_ascii_uppercase();
        let matches = |node: u32| {
            if node == root || !self.live(node) {
                return false;
            }
            let bytes = self.name_bytes(node);
            let ascii_match = query_is_ascii
                && bytes.windows(needle.len()).any(|window| {
                    (window[0] == first || window[0] == first_upper)
                        && window.eq_ignore_ascii_case(needle)
                });
            let matched = ascii_match
                || ((!query_is_ascii || !bytes.is_ascii())
                    && self.name(node).to_lowercase().contains(&query));
            matched && (root == 0 || self.ancestors(node).skip(1).any(|parent| parent == root))
        };
        // Stop after the first page of matching blocks and preserve arena order.
        let blocks = (self.len() as u32).div_ceil(16_384);
        let mut slots = Vec::new();
        for start in (0..blocks).step_by(16) {
            let end = (start + 16).min(blocks);
            let matches_in_block = |block: u32| {
                ((block * 16_384)..((block + 1) * 16_384).min(self.len() as u32))
                    .filter(|&node| matches(node))
                    .take(limit + 1)
                    .collect::<Vec<_>>()
            };
            if end - start == 1 {
                slots.extend(matches_in_block(start));
            } else {
                let batch: Vec<_> = (start..end).into_par_iter().map(matches_in_block).collect();
                slots.extend(batch.into_iter().flatten());
            }
            if slots.len() > limit {
                break;
            }
        }
        let truncated = slots.len() > limit;
        let hits = slots
            .into_iter()
            .take(limit)
            .map(|node| StorageSearchHit {
                node: self.node(node),
                path: self.path(node).to_string_lossy().into_owned(),
            })
            .collect();
        Ok(StorageSearchResponse { hits, truncated })
    }
}

struct FolderSlice<'a> {
    view: &'a View<'a>,
    groups: &'a mut Groups,
    nodes: &'a mut Vec<StorageNode>,
    threshold: f64,
    filter: Filter,
}

impl FolderSlice<'_> {
    fn push(
        &mut self,
        mut node: StorageNode,
        slot: u32,
        after: Option<u32>,
        depth: u8,
        budget: usize,
    ) -> Result<(), String> {
        let remaining = budget - 1;
        if depth == 0 || remaining == 0 || !node.is_dir {
            self.nodes.push(node);
            return Ok(());
        }
        let scope = Scope {
            parent: slot,
            after,
            filter: self.filter,
        };
        let children = self.view.scope_children(&scope);
        let mut take = children
            .iter()
            .take(VISIBLE_CHILDREN)
            .enumerate()
            .take_while(|(pos, child)| {
                (node.id >= SYNTHETIC_START && *pos == 0)
                    || self.view.totals(**child).bytes as f64 >= self.threshold
            })
            .count()
            .min(remaining);
        if take < children.len() && take == remaining && remaining > 1 {
            take -= 1;
        }
        let tail = if take < children.len()
            && take < remaining
            && (take != 0 || node.id < SYNTHETIC_START)
        {
            let mut totals = Totals::default();
            for &child in &children[take..] {
                totals.add(self.view.totals(child));
            }
            let scope = Scope {
                after: children
                    .get(..take)
                    .and_then(|shown| shown.last().copied())
                    .or(after),
                ..scope
            };
            let group = self.groups.register(Group {
                scope,
                selection: Selection::Folders,
            })?;
            Some(group_node(
                group,
                node.id,
                "Other / Small files".into(),
                totals,
                FileCategory::Other,
            ))
        } else {
            None
        };
        let id = node.id;
        node.children_ids.extend(
            children[..take]
                .iter()
                .map(|&slot| self.view.index.root_id + slot),
        );
        node.children_ids.extend(tail.iter().map(|tail| tail.id));
        self.nodes.push(node);
        let mut extra = remaining - take - usize::from(tail.is_some());
        let mut dirs = children[..take]
            .iter()
            .filter(|&&slot| self.view.index.is_dir(slot))
            .count();
        for &child in &children[..take] {
            let mut node = self.view.node(child);
            node.parent_id = Some(id);
            let start = self.nodes.len();
            let child_budget = if node.is_dir {
                1 + extra / dirs.max(1)
            } else {
                1
            };
            dirs -= usize::from(node.is_dir);
            self.push(node, child, None, depth - 1, child_budget)?;
            extra -= self.nodes.len() - start - 1;
        }
        self.nodes.extend(tail);
        Ok(())
    }
}

fn classifier_label(category: FileCategory) -> &'static str {
    match category {
        FileCategory::Apps => "Apps",
        FileCategory::Media => "Media",
        FileCategory::Documents => "Documents",
        FileCategory::Dev => "Dev",
        FileCategory::System => "System",
        FileCategory::Cache => "Cache",
        FileCategory::Archives => "Archives",
        FileCategory::Other => "Other",
    }
}

pub(super) fn now() -> u32 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| {
            u32::try_from(elapsed.as_secs()).unwrap_or(u32::MAX)
        })
}

#[cfg(test)]
mod tests {
    use std::{path::Path, sync::atomic::AtomicBool};

    use super::*;
    use crate::storage::tests::IDENTITY;

    fn fixture() -> StorageIndex {
        let mut index = StorageIndex::new(Path::new("C:\\"), 100_000_000_000, IDENTITY);
        let project = index.add(0, "project", true, 0, 0).unwrap();
        let dev = index.add(project, "node_modules", true, 0, 0).unwrap();
        let nested = index.add(dev, "node_modules", true, 0, 0).unwrap();
        let dist = index.add(project, "dist", true, 0, 0).unwrap();
        let outside = index.add(0, "dist", true, 0, 0).unwrap();
        let cache = index.add(0, "GPUCache", true, 0, 0).unwrap();
        let now = now();
        for (dir, name, size, age) in [
            (project, "package.json", 1, 0),
            (nested, "library.JS", 10, 10),
            (dist, "artifact", 20, 40),
            (outside, "keep.bin", 30, 45),
            (cache, "cached.tmp", 40, 97),
            (0, "debug.LOG", 50, 85),
            (0, "disk.iso", 1 << 30, 215),
            (0, "ÉTÉ.txt", 50 << 20, 381),
            (0, "unknown-age", 30, u32::MAX),
        ] {
            index
                .add(
                    dir,
                    name,
                    false,
                    size,
                    now.saturating_sub(age.saturating_mul(DAY)),
                )
                .unwrap();
        }
        index.finish(&AtomicBool::new(false)).unwrap();
        index
    }

    #[test]
    fn groups_exact_recursive_totals_by_category_extension_and_age() {
        let index = fixture();
        for (mode, expected) in [
            (Mode::Category, vec!["Archives", "Documents", "Cache"]),
            (Mode::Extension, vec![".iso", ".txt", ".js", "No extension"]),
            (
                Mode::Age,
                vec!["< 7d", "7–30d", "1–6mo", "6–12mo", "> 1yr", "Unknown"],
            ),
        ] {
            let view = index
                .subtree(
                    index.root_id,
                    ViewOptions {
                        mode,
                        ..ViewOptions::default()
                    },
                )
                .unwrap();
            assert_eq!(view.category_totals.values().sum::<u64>(), index.sizes[0]);
            assert_eq!(view.category_totals[&FileCategory::Cache], 90);
            assert_eq!(view.category_totals[&FileCategory::Dev], 11);
            assert_eq!(
                view.nodes
                    .iter()
                    .skip(1)
                    .map(|node| node.size_bytes)
                    .sum::<u64>(),
                index.sizes[0]
            );
            for label in expected {
                assert!(
                    view.nodes.iter().any(|node| node.name == label),
                    "missing {label:?}"
                );
            }
            let bucket = &view.nodes[1];
            let drill = index.subtree(bucket.id, ViewOptions::default()).unwrap();
            assert_eq!(drill.nodes[0].size_bytes, bucket.size_bytes);
            assert!(
                drill
                    .nodes
                    .iter()
                    .skip(1)
                    .all(|node| node.parent_id == Some(bucket.id))
            );
        }
    }

    #[test]
    fn filters_each_bloat_preset_and_counts_nested_caches_once() {
        let index = fixture();
        let now = now();
        let bloat = index.bloat_summary(now);
        assert_eq!(
            (bloat.dev_caches.total_bytes, bloat.dev_caches.item_count),
            (30, 2)
        );
        assert_eq!(
            (bloat.temp_caches.total_bytes, bloat.temp_caches.item_count),
            (90, 2)
        );
        assert_eq!(
            (bloat.large_files.total_bytes, bloat.large_files.item_count),
            (1 << 30, 1)
        );
        assert_eq!(
            (bloat.stale_files.total_bytes, bloat.stale_files.item_count),
            ((1 << 30) + (50 << 20), 2)
        );
        assert_eq!(bloat.dev_caches.top_nodes[0].name, "dist");
        assert_eq!(bloat.temp_caches.top_nodes[0].name, "debug.LOG");
        for (filter, size, count) in [
            (Filter::All, index.sizes[0], 9),
            (Filter::DevCaches, 30, 2),
            (Filter::TempCaches, 90, 2),
            (Filter::Large1Gb, 1 << 30, 1),
            (Filter::Stale6Mo, (1 << 30) + (50 << 20), 2),
        ] {
            let response = index
                .subtree(
                    index.root_id,
                    ViewOptions {
                        filter,
                        ..ViewOptions::default()
                    },
                )
                .unwrap();
            assert_eq!(response.category_totals.values().sum::<u64>(), size);
            assert_eq!(
                (response.nodes[0].size_bytes, response.nodes[0].file_count),
                (size, count)
            );
        }
        let dev = index.search(index.root_id, "node_modules", 1).unwrap().hits[0]
            .node
            .id;
        let drill = index
            .subtree(
                dev,
                ViewOptions {
                    filter: Filter::DevCaches,
                    ..ViewOptions::default()
                },
            )
            .unwrap();
        assert_eq!(drill.nodes[0].size_bytes, 10);
    }

    #[test]
    fn caps_bloat_targets_at_fifteen_and_orders_by_size() {
        let mut index = StorageIndex::new(Path::new("C:\\"), 10_000, IDENTITY);
        for bytes in 1..=30 {
            index
                .add(0, &format!("{bytes}.log"), false, bytes, 0)
                .unwrap();
        }
        index.finish(&AtomicBool::new(false)).unwrap();
        let bucket = index.bloat_summary(now()).temp_caches;
        assert_eq!(
            (
                bucket.item_count,
                bucket.total_bytes,
                bucket.top_nodes.len()
            ),
            (30, 465, 15)
        );
        assert_eq!(bucket.top_nodes.first().unwrap().size_bytes, 30);
        assert_eq!(bucket.top_nodes.last().unwrap().size_bytes, 16);
    }

    #[test]
    fn enforces_node_budget_and_reaches_three_levels() {
        let index = fixture();
        let options = ViewOptions::new(Some(3), Some(0.0), Some(320), None, None).unwrap();
        let view = index.subtree(index.root_id, options).unwrap();
        assert!(view.nodes.iter().any(|entry| entry.name == "artifact"));
        assert!(!view.nodes.iter().any(|entry| entry.name == "library.JS"));
        for budget in 1..=12 {
            let view = index
                .subtree(index.root_id, ViewOptions { budget, ..options })
                .unwrap();
            assert!(view.nodes.len() <= budget);
            for id in view.nodes.iter().flat_map(|node| &node.children_ids) {
                assert!(view.nodes.iter().any(|node| node.id == *id));
            }
        }
    }

    #[test]
    fn collapses_and_drills_into_small_siblings_without_losing_totals() {
        let mut index = StorageIndex::new(Path::new("C:\\"), 10_000, IDENTITY);
        index.add(0, "big.iso", false, 9000, 0).unwrap();
        for number in 0..100 {
            index
                .add(0, &format!("{number}.txt"), false, 10, 0)
                .unwrap();
        }
        index.finish(&AtomicBool::new(false)).unwrap();
        let first = index
            .subtree(index.root_id, ViewOptions::default())
            .unwrap();
        assert_eq!(first.nodes.len(), 3);
        let group = &first.nodes[2];
        assert_eq!(
            (group.name.as_str(), group.size_bytes, group.file_count),
            ("Other / Small files", 1000, 100)
        );
        let drill = index.subtree(group.id, ViewOptions::default()).unwrap();
        assert_eq!(drill.nodes.len(), VISIBLE_CHILDREN + 2);
        assert_eq!(drill.breadcrumb.last().unwrap().id, group.id);
        assert_eq!(drill.nodes[1].parent_id, Some(group.id));
        let remainder = drill.nodes.last().unwrap();
        assert_eq!((remainder.size_bytes, remainder.file_count), (400, 40));
        let last = index.subtree(remainder.id, ViewOptions::default()).unwrap();
        assert_eq!(last.nodes.len(), 41);

        let collapsed = index
            .subtree(
                index.root_id,
                ViewOptions {
                    ratio: 1.0,
                    ..ViewOptions::default()
                },
            )
            .unwrap();
        let all = collapsed.nodes[1].id;
        let drill = index
            .subtree(
                all,
                ViewOptions {
                    ratio: 1.0,
                    ..ViewOptions::default()
                },
            )
            .unwrap();
        assert_ne!(drill.nodes.last().unwrap().id, all);
    }

    #[test]
    fn searches_deep_names_case_insensitively_and_honors_scope_and_limit() {
        let index = fixture();
        let found = index.search(index.root_id, " LIBRARY.js ", 10).unwrap();
        assert_eq!(found.hits.len(), 1);
        assert!(
            found.hits[0]
                .path
                .ends_with("node_modules\\node_modules\\library.JS")
        );
        assert_eq!(
            index.search(index.root_id, "été", 10).unwrap().hits[0]
                .node
                .name,
            "ÉTÉ.txt"
        );
        let aliases = index.search(index.root_id, "dist", 1).unwrap();
        assert_eq!(aliases.hits.len(), 1);
        assert!(aliases.truncated);
        let outside = index
            .children(0)
            .iter()
            .find(|&&node| index.name(node) == "dist")
            .unwrap();
        assert!(
            index
                .search(index.root_id + outside, "library", 10)
                .unwrap()
                .hits
                .is_empty()
        );
        assert_eq!(
            index
                .search(index.root_id + outside, "keep", 10)
                .unwrap()
                .hits
                .len(),
            1
        );
        assert!(index.search(u32::MAX, "keep", 10).is_err());
    }
}
