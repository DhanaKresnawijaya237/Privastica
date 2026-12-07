use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::hash::{DefaultHasher, Hasher};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering::Relaxed};

use crate::contracts::{FileCategory, ScanMethod, StorageNode};

use super::{FileIdentity, SYNTHETIC_START, check_cancel, classifier, query::Groups};

pub(super) const NONE: u32 = u32::MAX;
pub(super) const RECORD_MASK: u64 = (1 << 48) - 1;
const DIR: u8 = 1 << 4;
const PATH_RULE: u8 = 1 << 5;
const DELETED: u8 = 1 << 6;
const CATEGORY_MASK: u8 = 15;
const NAME_CACHE_SLOTS: usize = 16_384;
static NEXT_NODE: AtomicU32 = AtomicU32::new(0);

pub(super) const CATEGORIES: [FileCategory; 8] = [
    FileCategory::Apps,
    FileCategory::Media,
    FileCategory::Documents,
    FileCategory::Dev,
    FileCategory::System,
    FileCategory::Cache,
    FileCategory::Archives,
    FileCategory::Other,
];

#[derive(Default)]
pub(super) struct MftLookup {
    pub mft_to_node: Vec<u32>,
    pub(super) sequences: Vec<u16>,
    #[cfg(windows)]
    pub cursor: Option<ntfs_reader::JournalPosition>,
}

impl MftLookup {
    pub fn slot(&self, reference: u64) -> Option<u32> {
        let node = *self.mft_to_node.get((reference & RECORD_MASK) as usize)?;
        (self.sequences.get(node as usize) == Some(&((reference >> 48) as u16))).then_some(node)
    }

    pub fn has_reference(&self, node: u32) -> bool {
        (node as usize) < self.sequences.len()
    }

    pub fn reference_at(&self, number: u64) -> Option<u64> {
        let node = *self.mft_to_node.get(number as usize)?;
        Some(number | (u64::from(*self.sequences.get(node as usize)?) << 48))
    }

    pub fn insert(&mut self, node: u32, reference: u64) {
        let number = (reference & RECORD_MASK) as usize;
        if number >= self.mft_to_node.len() {
            if number >= self.mft_to_node.capacity() {
                self.mft_to_node
                    .reserve_exact(number + 4096 - self.mft_to_node.len());
            }
            self.mft_to_node.resize(number + 1, NONE);
        }
        if node as usize >= self.sequences.len() {
            self.sequences.resize(node as usize + 1, 0);
        }
        self.mft_to_node[number] = node;
        self.sequences[node as usize] = (reference >> 48) as u16;
    }
}

#[derive(Default)]
pub(super) struct DirectoryRows {
    pub bits: Vec<u64>,
    pub prefix_counts: Vec<u32>,
}

impl DirectoryRows {
    fn push(&mut self, node: u32, is_dir: bool, count: u32) {
        if node % 64 == 0 {
            self.bits.push(0);
            self.prefix_counts.push(count);
        }
        if is_dir {
            *self.bits.last_mut().unwrap() |= 1 << (node % 64);
        }
    }

    fn row(&self, node: u32) -> usize {
        let word = (node / 64) as usize;
        let mask = (1u64 << (node % 64)) - 1;
        (self.prefix_counts[word] + (self.bits[word] & mask).count_ones()) as usize
    }
}

#[derive(Clone, Debug)]
pub(super) struct ScanMeta {
    pub duration_ms: u64,
    pub method: ScanMethod,
    pub scanned_at_unix: u64,
    pub fallback_reason: Option<String>,
}

impl Default for ScanMeta {
    fn default() -> Self {
        Self {
            duration_ms: 0,
            method: ScanMethod::Walk,
            scanned_at_unix: 0,
            fallback_reason: None,
        }
    }
}

pub(super) struct StorageIndex {
    pub(super) names_blob: Vec<u8>,
    name_cache: Vec<u32>,
    pub(super) name_offset: Vec<u32>,
    pub(super) name_len: Vec<u16>,
    pub parents: Vec<u32>,
    pub sizes: Vec<u64>,
    pub(super) file_counts: Vec<u32>,
    pub modified_unix: Vec<u32>,
    pub(super) flags_and_cat: Vec<u8>,
    pub(super) directory_rows: DirectoryRows,
    pub(super) children_offset: Vec<u32>,
    pub(super) children_flat: Vec<u32>,
    // Replace only the CSR rows affected by a rescan. A full scan compacts them again.
    pub(super) changed_rows: HashMap<u32, Vec<u32>>,
    pub mft: Option<MftLookup>,
    pub root_id: u32,
    id_capacity: u32,
    pub total_drive_bytes: u64,
    pub identity: FileIdentity,
    pub meta: ScanMeta,
    pub groups: Mutex<Groups>,
}

impl StorageIndex {
    pub fn new(root: &Path, total_drive_bytes: u64, identity: FileIdentity) -> Self {
        let mut index = Self {
            names_blob: Vec::new(),
            name_cache: vec![NONE; NAME_CACHE_SLOTS],
            name_offset: Vec::new(),
            name_len: Vec::new(),
            parents: Vec::new(),
            sizes: Vec::new(),
            file_counts: Vec::new(),
            modified_unix: Vec::new(),
            flags_and_cat: Vec::new(),
            directory_rows: DirectoryRows::default(),
            children_offset: Vec::new(),
            children_flat: Vec::new(),
            changed_rows: HashMap::new(),
            mft: None,
            root_id: 0,
            id_capacity: 0,
            total_drive_bytes,
            identity,
            meta: ScanMeta::default(),
            groups: Mutex::default(),
        };
        index
            .add(NONE, &root.to_string_lossy(), true, 0, 0)
            .expect("drive root fits in arena");
        index
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn from_parts(
        names_blob: Vec<u8>,
        name_offset: Vec<u32>,
        name_len: Vec<u16>,
        parents: Vec<u32>,
        sizes: Vec<u64>,
        file_counts: Vec<u32>,
        modified_unix: Vec<u32>,
        flags_and_cat: Vec<u8>,
        directory_rows: DirectoryRows,
        children_offset: Vec<u32>,
        children_flat: Vec<u32>,
        changed_rows: HashMap<u32, Vec<u32>>,
        mft: Option<MftLookup>,
        total_drive_bytes: u64,
        identity: FileIdentity,
        meta: ScanMeta,
    ) -> Result<Self, String> {
        let node_count = parents.len();
        if node_count == 0 || node_count > SYNTHETIC_START as usize {
            return Err("Invalid node count in cached storage index.".into());
        }
        if name_offset.len() != node_count
            || name_len.len() != node_count
            || sizes.len() != node_count
            || modified_unix.len() != node_count
            || flags_and_cat.len() != node_count
        {
            return Err("Mismatched column lengths in cached storage index.".into());
        }
        let words = node_count.div_ceil(64);
        if directory_rows.bits.len() != words || directory_rows.prefix_counts.len() != words {
            return Err("Invalid directory bitmap in cached storage index.".into());
        }
        if children_offset.len() != file_counts.len() + 1 {
            return Err("Invalid CSR offsets in cached storage index.".into());
        }
        let mut prev_off = 0u32;
        for &off in &children_offset {
            if off < prev_off || off as usize > children_flat.len() {
                return Err("Corrupt CSR offset range in cached storage index.".into());
            }
            prev_off = off;
        }
        for &child in &children_flat {
            if child as usize >= node_count {
                return Err("Out-of-bounds child index in cached storage index.".into());
            }
        }
        for (&parent, children) in &changed_rows {
            if parent as usize >= node_count {
                return Err("Out-of-bounds changed_rows key in cached storage index.".into());
            }
            for &child in children {
                if child as usize >= node_count {
                    return Err("Out-of-bounds changed_rows child in cached storage index.".into());
                }
            }
        }
        let names_str = std::str::from_utf8(&names_blob)
            .map_err(|_| "Invalid UTF-8 name blob in cached storage index.")?;
        for i in 0..node_count {
            let start = name_offset[i] as usize;
            let end = start
                .checked_add(usize::from(name_len[i]))
                .ok_or("Name slice overflow in cached storage index.")?;
            if end > names_blob.len()
                || !names_str.is_char_boundary(start)
                || !names_str.is_char_boundary(end)
            {
                return Err("Out-of-bounds or invalid UTF-8 name slice in cached storage index.".into());
            }
            let parent = parents[i];
            if parent != NONE && parent as usize >= node_count {
                return Err("Out-of-bounds parent index in cached storage index.".into());
            }
            if (flags_and_cat[i] & CATEGORY_MASK) as usize >= CATEGORIES.len() {
                return Err("Invalid category tag in cached storage index.".into());
            }
            if flags_and_cat[i] & DIR != 0 && directory_rows.row(i as u32) >= file_counts.len() {
                return Err("Directory row index out of bounds in cached storage index.".into());
            }
        }
        if let Some(lookup) = &mft {
            for &slot in &lookup.mft_to_node {
                if slot != NONE && slot as usize >= node_count {
                    return Err("Out-of-bounds MFT lookup slot in cached storage index.".into());
                }
            }
        }

        let mut index = Self {
            names_blob,
            name_cache: Vec::new(),
            name_offset,
            name_len,
            parents,
            sizes,
            file_counts,
            modified_unix,
            flags_and_cat,
            directory_rows,
            children_offset,
            children_flat,
            changed_rows,
            mft,
            root_id: 0,
            id_capacity: 0,
            total_drive_bytes,
            identity,
            meta,
            groups: Mutex::default(),
        };
        index.assign_node_ids()?;
        Ok(index)
    }

    pub(super) fn assign_node_ids(&mut self) -> Result<(), String> {
        let count = self.len() as u32;
        let capacity = count
            .saturating_add((count / 4).max(65_536))
            .min(SYNTHETIC_START);
        #[allow(deprecated)]
        let start = NEXT_NODE
            .fetch_update(Relaxed, Relaxed, |id| {
                let remaining = SYNTHETIC_START - id;
                (remaining >= count).then(|| id + capacity.min(remaining))
            })
            .map_err(|_| "Storage node IDs exhausted. Restart Privastica.".to_string())?;
        self.root_id = start;
        self.id_capacity = capacity.min(SYNTHETIC_START - start);
        Ok(())
    }

    pub fn len(&self) -> usize {
        self.parents.len()
    }

    pub fn check_capacity(&self, nodes: usize, name_bytes: usize) -> Result<(), String> {
        let capacity = if self.id_capacity == 0 {
            SYNTHETIC_START
        } else {
            self.id_capacity
        };
        if nodes > capacity as usize - self.len() {
            return Err("The storage index has exhausted its node IDs. Run a full scan.".into());
        }
        if name_bytes > u32::MAX as usize - self.names_blob.len() {
            return Err("The storage index has exhausted its name arena. Run a full scan.".into());
        }
        Ok(())
    }

    pub fn reserve_patch(&mut self, nodes: usize, name_bytes: usize) {
        fn reserve<T>(items: &mut Vec<T>, additional: usize, slack: usize) {
            if additional > items.capacity() - items.len() {
                items.reserve_exact(additional + slack);
            }
        }

        const NODE_SLACK: usize = 8192;
        reserve(&mut self.names_blob, name_bytes, 128 * 1024);
        reserve(&mut self.name_offset, nodes, NODE_SLACK);
        reserve(&mut self.name_len, nodes, NODE_SLACK);
        reserve(&mut self.parents, nodes, NODE_SLACK);
        reserve(&mut self.sizes, nodes, NODE_SLACK);
        reserve(&mut self.modified_unix, nodes, NODE_SLACK);
        reserve(&mut self.flags_and_cat, nodes, NODE_SLACK);
        if let Some(mft) = &mut self.mft {
            reserve(&mut mft.sequences, nodes, NODE_SLACK);
        }
    }

    pub fn add(
        &mut self,
        parent: u32,
        name: &str,
        is_dir: bool,
        size: u64,
        modified: u32,
    ) -> Result<u32, String> {
        self.check_capacity(1, name.len())?;
        if name.len() > u16::MAX as usize {
            return Err("A filename exceeds the storage index limit.".into());
        }
        let node = self.len() as u32;
        let offset = self.store_name(node, name.as_bytes());
        self.name_offset.push(offset);
        self.name_len.push(name.len() as u16);
        self.parents.push(parent);
        self.sizes.push(size);
        self.directory_rows
            .push(node, is_dir, self.file_counts.len() as u32);
        if is_dir {
            self.file_counts.push(0);
        }
        self.modified_unix.push(modified);
        self.flags_and_cat.push(if is_dir { DIR } else { 0 });
        Ok(node)
    }

    fn store_name(&mut self, node: u32, name: &[u8]) -> u32 {
        if !self.name_cache.is_empty() {
            let mut hash = DefaultHasher::new();
            hash.write(name);
            let slot = hash.finish() as usize % NAME_CACHE_SLOTS;
            let previous = self.name_cache[slot];
            if previous != NONE && self.name_bytes(previous) == name {
                return self.name_offset[previous as usize];
            }
            self.name_cache[slot] = node;
        }
        let offset = self.names_blob.len() as u32;
        self.names_blob.extend_from_slice(name);
        offset
    }

    pub fn rename(&mut self, node: u32, name: &str) {
        debug_assert!(name.len() <= u16::MAX as usize);
        self.name_offset[node as usize] = self.names_blob.len() as u32;
        self.name_len[node as usize] = name.len() as u16;
        self.names_blob.extend_from_slice(name.as_bytes());
    }

    pub fn name_bytes(&self, node: u32) -> &[u8] {
        let offset = self.name_offset[node as usize] as usize;
        let len = self.name_len[node as usize] as usize;
        &self.names_blob[offset..offset + len]
    }

    pub fn name(&self, node: u32) -> &str {
        std::str::from_utf8(self.name_bytes(node)).expect("arena stores UTF-8")
    }

    pub fn live(&self, node: u32) -> bool {
        self.flags_and_cat
            .get(node as usize)
            .is_some_and(|flags| flags & DELETED == 0)
    }

    pub fn is_dir(&self, node: u32) -> bool {
        self.flags_and_cat[node as usize] & DIR != 0
    }

    pub fn file_count(&self, node: u32) -> u32 {
        if self.is_dir(node) {
            self.file_counts[self.directory_rows.row(node)]
        } else {
            1
        }
    }

    pub fn category(&self, node: u32) -> FileCategory {
        CATEGORIES[(self.flags_and_cat[node as usize] & CATEGORY_MASK) as usize]
    }

    pub fn slot(&self, id: u32) -> Result<u32, String> {
        id.checked_sub(self.root_id)
            .filter(|&node| self.live(node))
            .ok_or_else(|| "Storage item is no longer available. Refresh the scan.".into())
    }

    pub fn node(&self, node: u32) -> StorageNode {
        let parent = self.parents[node as usize];
        let modified = self.modified_unix[node as usize];
        StorageNode {
            id: self.root_id + node,
            parent_id: (parent != NONE).then(|| self.root_id + parent),
            name: self.name(node).into(),
            is_dir: self.is_dir(node),
            size_bytes: self.sizes[node as usize],
            file_count: self.file_count(node).into(),
            category: self.category(node),
            children_ids: Vec::new(),
            modified_unix: (modified != 0).then_some(modified),
        }
    }

    pub fn children(&self, node: u32) -> &[u32] {
        if let Some(row) = self.changed_rows.get(&node) {
            return row;
        }
        if !self
            .flags_and_cat
            .get(node as usize)
            .is_some_and(|flags| flags & DIR != 0)
        {
            return &[];
        }
        let row = self.directory_rows.row(node);
        let Some(offsets) = self.children_offset.get(row..row + 2) else {
            return &[];
        };
        &self.children_flat[offsets[0] as usize..offsets[1] as usize]
    }

    pub fn ancestors(&self, node: u32) -> impl Iterator<Item = u32> + '_ {
        std::iter::successors(Some(node), |&node| {
            let parent = self.parents[node as usize];
            (parent != NONE).then_some(parent)
        })
    }

    pub fn path(&self, node: u32) -> PathBuf {
        let chain: Vec<_> = self.ancestors(node).collect();
        chain.iter().rev().map(|&node| self.name(node)).collect()
    }

    pub fn classify(&mut self, node: u32) {
        let parent = self.parents[node as usize];
        let inherited = (parent != NONE && self.flags_and_cat[parent as usize] & PATH_RULE != 0)
            .then(|| self.category(parent));
        let is_dir = self.is_dir(node);
        let name = self.name(node);
        let rule = if parent == NONE {
            classifier::root_rule(name)
        } else {
            let grandparent = self.parents[parent as usize];
            let mut root_components = classifier::path_components(self.name(0)).rev();
            let (parent_name, grandparent_name) = match grandparent {
                NONE => (
                    root_components.next().unwrap_or_default(),
                    root_components.next().unwrap_or_default(),
                ),
                0 => (
                    self.name(parent),
                    root_components.next().unwrap_or_default(),
                ),
                _ => (self.name(parent), self.name(grandparent)),
            };
            classifier::path_rule(name, is_dir, inherited, parent_name, grandparent_name)
        };
        let category = rule.unwrap_or_else(|| {
            if is_dir {
                FileCategory::Other
            } else {
                classifier::file_category(name)
            }
        });
        self.flags_and_cat[node as usize] = (if is_dir { DIR } else { 0 })
            | (if rule.is_some() { PATH_RULE } else { 0 })
            | category as u8;
    }

    pub fn build_rows(&mut self, cancel: &AtomicBool) -> Result<(), String> {
        let len = self.len();
        let rows = self.file_counts.len();
        self.children_offset = vec![0; rows + 1];
        for &parent in &self.parents {
            if parent != NONE {
                self.children_offset[self.directory_rows.row(parent) + 1] += 1;
            }
        }
        for pos in 1..=rows {
            self.children_offset[pos] += self.children_offset[pos - 1];
        }
        self.children_flat = vec![0; self.children_offset[rows] as usize];
        let mut insertion = self.children_offset.clone();
        for (node, &parent) in self.parents.iter().enumerate() {
            if parent != NONE {
                let cursor = &mut insertion[self.directory_rows.row(parent)];
                self.children_flat[*cursor as usize] = node as u32;
                *cursor += 1;
            }
        }
        drop(insertion);

        let mut visited = vec![false; len];
        let mut directories = vec![0];
        let mut cursor = 0;
        while cursor < directories.len() {
            check_cancel(cancel)?;
            let node = directories[cursor];
            self.classify(node);
            visited[node as usize] = true;
            let row = self.directory_rows.row(node);
            let start = self.children_offset[row] as usize;
            let end = self.children_offset[row + 1] as usize;
            for position in start..end {
                let child = self.children_flat[position];
                if self.is_dir(child) {
                    directories.push(child);
                } else {
                    self.classify(child);
                    visited[child as usize] = true;
                }
            }
            cursor += 1;
        }
        for (node, visited) in visited.into_iter().enumerate() {
            if !visited {
                self.flags_and_cat[node] |= DELETED;
            }
        }
        for node in directories.into_iter().rev() {
            check_cancel(cancel)?;
            self.roll(node);
            let row = self.directory_rows.row(node);
            let start = self.children_offset[row] as usize;
            let end = self.children_offset[row + 1] as usize;
            self.children_flat[start..end]
                .sort_unstable_by_key(|&child| (Reverse(self.sizes[child as usize]), child));
        }

        self.name_cache = Vec::new();
        Ok(())
    }

    pub fn finish(&mut self, cancel: &AtomicBool) -> Result<(), String> {
        self.build_rows(cancel)?;
        self.assign_node_ids()?;
        self.names_blob.shrink_to_fit();
        self.name_offset.shrink_to_fit();
        self.name_len.shrink_to_fit();
        self.parents.shrink_to_fit();
        self.sizes.shrink_to_fit();
        self.file_counts.shrink_to_fit();
        self.modified_unix.shrink_to_fit();
        self.flags_and_cat.shrink_to_fit();
        self.directory_rows.bits.shrink_to_fit();
        self.directory_rows.prefix_counts.shrink_to_fit();
        if let Some(mft) = &mut self.mft {
            mft.sequences.shrink_to_fit();
        }
        Ok(())
    }

    fn roll(&mut self, node: u32) {
        let mut size = 0u64;
        let mut files = 0u32;
        let flags = self.flags_and_cat[node as usize];
        let mut category_bytes = [0u64; CATEGORIES.len()];
        for &child in self.children(node) {
            let child_size = self.sizes[child as usize];
            size = size.saturating_add(child_size);
            files = files.saturating_add(self.file_count(child));
            if flags & PATH_RULE == 0 {
                let bytes = &mut category_bytes[self.category(child) as usize];
                *bytes = bytes.saturating_add(child_size);
            }
        }
        self.sizes[node as usize] = size;
        self.file_counts[self.directory_rows.row(node)] = files;
        if flags & PATH_RULE == 0 {
            let category = CATEGORIES
                .into_iter()
                .zip(category_bytes)
                .filter(|&(_, bytes)| bytes > 0)
                .max_by_key(|&(category, bytes)| (bytes, Reverse(category)))
                .map_or(FileCategory::Other, |(category, _)| category);
            self.flags_and_cat[node as usize] = (flags & !CATEGORY_MASK) | category as u8;
        }
    }

    pub fn row_mut(&mut self, node: u32) -> &mut Vec<u32> {
        if !self.changed_rows.contains_key(&node) {
            let row = self.children(node).to_vec();
            self.changed_rows.insert(node, row);
        }
        self.changed_rows.get_mut(&node).unwrap()
    }

    pub fn mark_deleted(&mut self, node: u32) {
        let mut queue = vec![node];
        while let Some(node) = queue.pop() {
            if self.live(node) {
                queue.extend_from_slice(self.children(node));
                self.changed_rows.remove(&node);
                self.flags_and_cat[node as usize] |= DELETED;
            }
        }
    }

    pub fn reroll(&mut self, dirty: HashSet<u32>, reclassify: HashSet<u32>) {
        let mut dirty = dirty;
        for node in reclassify
            .iter()
            .copied()
            .filter(|&node| self.live(node))
            .collect::<Vec<_>>()
        {
            if self
                .ancestors(node)
                .skip(1)
                .any(|ancestor| reclassify.contains(&ancestor))
            {
                continue;
            }
            let mut stack = vec![node];
            while let Some(node) = stack.pop() {
                self.classify(node);
                if self.is_dir(node) {
                    dirty.insert(node);
                    stack.extend_from_slice(self.children(node));
                }
            }
        }
        let mut ancestors = HashMap::new();
        for node in dirty.into_iter().filter(|&node| self.live(node)) {
            let mut next = Some(node);
            let mut chain = Vec::new();
            let depth = loop {
                let Some(node) = next else { break 0 };
                if let Some(&depth) = ancestors.get(&node) {
                    break depth + 1;
                }
                chain.push(node);
                let parent = self.parents[node as usize];
                next = (parent != NONE).then_some(parent);
            };
            for (extra, node) in chain.into_iter().rev().enumerate() {
                ancestors.insert(node, depth + extra);
            }
        }
        let mut order: Vec<_> = ancestors.into_iter().collect();
        order.sort_unstable_by_key(|&(_, depth)| Reverse(depth));
        for (node, _) in order {
            self.roll(node);
            if self.children(node).windows(2).any(|pair| {
                (Reverse(self.sizes[pair[0] as usize]), pair[0])
                    > (Reverse(self.sizes[pair[1] as usize]), pair[1])
            }) {
                let mut row = std::mem::take(self.row_mut(node));
                row.sort_unstable_by_key(|&child| (Reverse(self.sizes[child as usize]), child));
                *self.row_mut(node) = row;
            }
        }
        self.groups = Mutex::default();
    }

    pub fn detach(&mut self, node: u32) {
        let parent = self.parents[node as usize];
        self.row_mut(parent).retain(|&child| child != node);
        self.mark_deleted(node);
        self.reroll(HashSet::from([parent]), HashSet::new());
    }

    pub fn replace_folder(&mut self, node: u32, fresh: &Self) -> Result<(), String> {
        let names = fresh
            .name_len
            .iter()
            .skip(1)
            .try_fold(0usize, |total, &len| {
                total
                    .checked_add(usize::from(len))
                    .ok_or("The folder exceeds the name arena capacity.")
            })?;
        self.check_capacity(fresh.len() - 1, names)?;
        self.reserve_patch(fresh.len() - 1, names);
        let first = self.len() as u32;
        let remap = |child| {
            if child == 0 {
                node
            } else {
                first + (child - 1)
            }
        };
        for child in 1..fresh.len() as u32 {
            self.add(
                remap(fresh.parents[child as usize]),
                fresh.name(child),
                fresh.is_dir(child),
                if fresh.is_dir(child) {
                    0
                } else {
                    fresh.sizes[child as usize]
                },
                fresh.modified_unix[child as usize],
            )?;
        }
        for old in std::mem::take(self.row_mut(node)) {
            self.mark_deleted(old);
        }
        for child in 0..fresh.len() as u32 {
            if fresh.is_dir(child) {
                self.changed_rows.insert(
                    remap(child),
                    fresh.children(child).iter().copied().map(remap).collect(),
                );
            }
        }
        self.modified_unix[node as usize] = fresh.modified_unix[0];
        #[cfg(windows)]
        if let Some(mft) = &mut self.mft {
            mft.cursor = None;
        }
        self.reroll(HashSet::from([node]), HashSet::from([node]));
        Ok(())
    }

    #[cfg(test)]
    pub fn retained_bytes(&self) -> usize {
        self.names_blob.capacity()
            + self.name_offset.capacity() * 4
            + self.name_len.capacity() * 2
            + self.parents.capacity() * 4
            + self.sizes.capacity() * 8
            + self.file_counts.capacity() * 4
            + self.modified_unix.capacity() * 4
            + self.flags_and_cat.capacity()
            + self.children_offset.capacity() * 4
            + self.children_flat.capacity() * 4
            + self.directory_rows.bits.capacity() * 8
            + self.directory_rows.prefix_counts.capacity() * 4
            + self.mft.as_ref().map_or(0, |mft| {
                mft.mft_to_node.capacity() * 4 + mft.sequences.capacity() * 2
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use FileCategory::*;

    #[test]
    fn rolls_up_the_category_with_the_most_combined_bytes() {
        let mut index =
            StorageIndex::new(Path::new(r"C:\"), 1000, FileIdentity { volume: 0, id: 0 });
        let mixed = index.add(0, "Mixed", true, 0, 0).unwrap();
        let empty = index.add(mixed, "Empty", true, 0, 0).unwrap();
        let video = index.add(mixed, "movie.mp4", false, 100, 0).unwrap();
        let notes = index.add(mixed, "notes.txt", false, 60, 0).unwrap();
        index.add(mixed, "report.pdf", false, 60, 0).unwrap();
        index.build_rows(&AtomicBool::new(false)).unwrap();

        assert_eq!(index.children(mixed)[0], video);
        assert_eq!(index.category(mixed), Documents);
        assert_eq!(index.category(empty), Other);
        index.detach(notes);
        assert_eq!(index.category(mixed), Media);
    }

    #[test]
    fn classifies_bin_files_by_their_windows_folder_ancestry() {
        let mut index =
            StorageIndex::new(Path::new(r"C:\"), 1000, FileIdentity { volume: 0, id: 0 });
        let mut files = Vec::new();
        for (folders, category) in [
            ("Games", Other),
            ("Program Files/Steam/steamapps", Apps),
            ("Program Files/Steam/ShaderCache", Cache),
            ("Program Files/Microsoft VS Code/resources", Dev),
            ("Projects/models", Dev),
            ("Users/Me/AppData/Local/Programs/Game", Apps),
        ] {
            let mut parent = 0;
            for folder in folders.split('/') {
                parent = index.add(parent, folder, true, 0, 0).unwrap();
            }
            let file = index.add(parent, "data.bin", false, 1, 0).unwrap();
            files.push((file, category));
        }
        index.build_rows(&AtomicBool::new(false)).unwrap();

        for (file, category) in files {
            assert_eq!(index.category(file), category, "{:?}", index.path(file));
        }

        let mut subtree = StorageIndex::new(
            Path::new(r"C:\Users\Me\AppData\Local"),
            1000,
            FileIdentity { volume: 0, id: 0 },
        );
        let programs = subtree.add(0, "Programs", true, 0, 0).unwrap();
        let bin = subtree.add(programs, "data.bin", false, 1, 0).unwrap();
        subtree.build_rows(&AtomicBool::new(false)).unwrap();
        assert_eq!(subtree.category(bin), Apps);
    }
}
