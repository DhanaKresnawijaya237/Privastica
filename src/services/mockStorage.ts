import { SYNTHETIC_START } from "../contracts/storage";
import type {
  BloatBucket,
  BloatSummary,
  CachedDriveSummary,
  FileCategory,
  StorageBreadcrumb,
  StorageFilterPreset,
  StorageGroupBy,
  StorageNode,
  StorageScanEvent,
  StorageSearchHit,
  StorageSearchResponse,
  StorageSubtreeResponse,
} from "../contracts/storage";
import type { DriveInfo } from "../contracts/system";

const mountPoint = "C:\\";
const totalDriveBytes = 1_000_204_886_016;
const mib = 1024 ** 2;
const gib = 1024 ** 3;
const DAY = 86_400;
const NOW_UNIX = Math.floor(Date.now() / 1000);

const arena: (StorageNode | undefined)[] = [];

type SyntheticGroup =
  | { kind: "small"; parentId: number; memberIds: number[]; filterPreset: StorageFilterPreset }
  | { kind: "metric"; parentId: number; mode: Exclude<StorageGroupBy, "folders">; key: string; memberIds: number[]; category: FileCategory; filterPreset: StorageFilterPreset };

const syntheticGroups = new Map<number, SyntheticGroup>();
let nextSyntheticId = SYNTHETIC_START;

function daysAgo(days: number): number {
  return NOW_UNIX - Math.round(days * DAY);
}

function addNode(
  parent: StorageNode | null,
  name: string,
  category: FileCategory,
  sizeBytes?: number,
  modifiedDaysAgo = 14,
): StorageNode {
  const node: StorageNode = {
    id: arena.length,
    parentId: parent?.id ?? null,
    name,
    category,
    isDir: sizeBytes === undefined,
    sizeBytes: sizeBytes ?? 0,
    fileCount: sizeBytes === undefined ? 0 : 1,
    childrenIds: [],
    modifiedUnix: daysAgo(modifiedDaysAgo),
  };
  arena.push(node);
  parent?.childrenIds.push(node.id);
  return node;
}

// Build realistic mock filesystem
const root = addNode(null, mountPoint, "system", undefined, 0);

const programFiles = addNode(root, "Program Files", "apps", undefined, 30);
const steam = addNode(programFiles, "Steam", "apps", undefined, 12);
addNode(steam, "Flight Simulator.pak", "apps", 140 * gib, 210);
addNode(steam, "Baldur's Gate 3.pak", "apps", 121 * gib, 45);
addNode(steam, "Forza Horizon 5.pak", "apps", 98 * gib, 280);
addNode(steam, "Cyberpunk 2077.pak", "apps", 68 * gib, 95);

const ollama = addNode(programFiles, "Ollama", "apps", undefined, 20);
addNode(ollama, "qwen2.5-32b.gguf", "apps", 19 * gib, 50);
addNode(ollama, "llama3.1-8b.gguf", "apps", 4800 * mib, 240);

const vscode = addNode(programFiles, "VS Code", "dev", undefined, 5);
addNode(vscode, "resources.pak", "dev", 460 * mib, 5);
addNode(vscode, "Code.exe", "dev", 170 * mib, 5);

const users = addNode(root, "Users", "documents", undefined, 1);

const videos = addNode(users, "Videos", "media", undefined, 4);
addNode(videos, "Capture archive.zip", "archives", 52 * gib, 410);
addNode(videos, "Weekend footage.mp4", "media", 16 * gib, 4);
addNode(videos, "Studio raw 4K.mov", "media", 11 * gib, 22);
addNode(videos, "Conference talk.mkv", "media", 4200 * mib, 215);

const projects = addNode(users, "Projects", "dev", undefined, 1);
addNode(projects, "dev-vm.vhdx", "dev", 25 * gib, 260);

const privasticaProj = addNode(projects, "Privastica", "dev", undefined, 1);
addNode(privasticaProj, "Cargo.toml", "dev", 8 * 1024, 1);
const rustTarget = addNode(privasticaProj, "target", "cache", undefined, 1);
addNode(rustTarget, "debug-deps.rlib", "cache", 6200 * mib, 1);
addNode(rustTarget, "release-lto.bin", "cache", 3100 * mib, 3);
const privNodeModules = addNode(privasticaProj, "node_modules", "cache", undefined, 2);
addNode(privNodeModules, "typescript-bundle.js", "cache", 680 * mib, 2);
addNode(privNodeModules, "vite-esbuild.wasm", "cache", 490 * mib, 2);

const webAppProj = addNode(projects, "dashboard-web", "dev", undefined, 18);
addNode(webAppProj, "package.json", "dev", 4 * 1024, 18);
const webNodeModules = addNode(webAppProj, "node_modules", "cache", undefined, 18);
addNode(webNodeModules, "next-swc-win32.node", "cache", 2400 * mib, 18);
addNode(webNodeModules, "react-ecosystem.tar", "cache", 1450 * mib, 21);

const mlProj = addNode(projects, "ml-pipeline", "dev", undefined, 35);
const venv = addNode(mlProj, ".venv", "cache", undefined, 35);
addNode(venv, "torch-cuda-12.dll", "cache", 4100 * mib, 35);
addNode(venv, "site-packages.bin", "cache", 1150 * mib, 40);

const downloads = addNode(users, "Downloads", "documents", undefined, 6);
addNode(downloads, "ubuntu-24.04-desktop.iso", "archives", 5900 * mib, 235);
addNode(downloads, "cuda-installer.tmp", "cache", 1450 * mib, 110);
addNode(downloads, "design-assets-v2.zip", "archives", 2300 * mib, 25);
addNode(downloads, "Q4-architecture.pdf", "documents", 185 * mib, 6);

const appData = addNode(users, "AppData", "cache", undefined, 1);
const tempDir = addNode(appData, "Temp", "cache", undefined, 1);
addNode(tempDir, "shader-cache.bin", "cache", 2100 * mib, 8);
addNode(tempDir, "crash-dump-2025.dmp", "cache", 1800 * mib, 195);
for (let index = 0; index < 180; index++) {
  addNode(tempDir, `cache-${String(index + 1).padStart(3, "0")}.tmp`, "cache", 65_536 * (1 + (index % 31)), 2 + (index % 90));
}

const windows = addNode(root, "Windows", "system", undefined, 10);
addNode(windows, "WinSxS image.wim", "system", 20 * gib, 45);
addNode(windows, "Recovery image.wim", "system", 8 * gib, 160);
addNode(root, "pagefile.sys", "system", 6 * gib, 0);

function recalculate(node: StorageNode) {
  const children = node.childrenIds
    .map((id) => arena[id])
    .filter((child): child is StorageNode => Boolean(child));
  children.sort((left, right) => right.sizeBytes - left.sizeBytes);
  node.childrenIds = children.map(({ id }) => id);
  node.sizeBytes = children.reduce((sum, child) => sum + child.sizeBytes, 0);
  node.fileCount = children.reduce((sum, child) => sum + child.fileCount, 0);
  const newest = children.reduce((max, child) => Math.max(max, child.modifiedUnix ?? 0), 0);
  if (newest > 0) node.modifiedUnix = newest;
}

for (const node of [...arena].reverse()) {
  if (node?.isDir) recalculate(node);
}

const DEV_CACHE_NAMES = new Set([
  "node_modules", ".venv", "venv", "__pycache__", ".pytest_cache",
  ".next", ".nuxt", ".turbo", ".parcel-cache", ".gradle", ".cargo",
]);
const PROJECT_OUTPUT_NAMES = new Set(["target", "dist", "build", "out", "bin", "obj"]);
const PROJECT_MARKERS = new Set(["cargo.toml", "package.json", "pyproject.toml", "pom.xml", "go.mod"]);
const TEMP_CACHE_DIR_NAMES = new Set(["temp", "tmp", "cache", "caches", "appdata cache", "shadercache"]);

function isDevCache(node: StorageNode): boolean {
  if (!node.isDir) return false;
  const lower = node.name.toLowerCase();
  if (DEV_CACHE_NAMES.has(lower)) return true;
  if (PROJECT_OUTPUT_NAMES.has(lower) && node.parentId !== null) {
    const parent = arena[node.parentId];
    if (parent) {
      return parent.childrenIds.some((id) => {
        const sibling = arena[id];
        return sibling && PROJECT_MARKERS.has(sibling.name.toLowerCase());
      });
    }
  }
  return false;
}

function isTempCache(node: StorageNode): boolean {
  const lower = node.name.toLowerCase();
  if (node.isDir) return TEMP_CACHE_DIR_NAMES.has(lower);
  return lower.endsWith(".tmp") || lower.endsWith(".dmp") || lower.endsWith(".bak") || lower.includes("shader-cache");
}

function isLarge1Gb(node: StorageNode): boolean {
  return !node.isDir && node.sizeBytes >= gib;
}

function isStale6Mo(node: StorageNode): boolean {
  const mod = node.modifiedUnix ?? 0;
  return !node.isDir && node.sizeBytes >= 50 * mib && mod > 0 && NOW_UNIX - mod > 180 * DAY;
}

function matchesPreset(node: StorageNode, preset: StorageFilterPreset): boolean {
  switch (preset) {
    case "all": return true;
    case "dev_caches": return isDevCache(node);
    case "temp_caches": return isTempCache(node);
    case "large_1gb": return isLarge1Gb(node);
    case "stale_6mo": return isStale6Mo(node);
  }
}

function metricLabel(mode: Exclude<StorageGroupBy, "folders">, file: StorageNode): string {
  if (mode === "category") {
    const labels: Record<FileCategory, string> = {
      apps: "Apps", media: "Media", documents: "Documents", dev: "Dev",
      system: "System", cache: "Cache", archives: "Archives", other: "Other",
    };
    return labels[file.category];
  }
  if (mode === "extension") {
    const dot = file.name.lastIndexOf(".");
    if (dot <= 0 || dot === file.name.length - 1) return "No extension";
    return file.name.slice(dot).toLowerCase();
  }
  const mod = file.modifiedUnix ?? 0;
  if (!mod) return "Unknown";
  const ageDays = Math.max(0, Math.floor((NOW_UNIX - mod) / DAY));
  if (ageDays <= 6) return "< 7d";
  if (ageDays <= 29) return "7–30d";
  if (ageDays <= 179) return "1–6mo";
  if (ageDays <= 365) return "6–12mo";
  return "> 1yr";
}

function checkDrive(drive: string) {
  if (!/^c:\\?$/i.test(drive.trim())) throw new Error(`Unknown mock drive: ${drive}`);
}

function physicalNode(id: number): StorageNode {
  const node = arena[id];
  if (!node) throw new Error(`Unknown mock storage node: ${id}`);
  return node;
}

function buildFilteredTotals(rootNode: StorageNode, preset: StorageFilterPreset): Map<number, { bytes: number; files: number }> | null {
  if (preset === "all") return null;
  const totals = new Map<number, { bytes: number; files: number }>();

  function hasMatchingAncestor(node: StorageNode): boolean {
    let cur = node.parentId !== null ? arena[node.parentId] : undefined;
    while (cur) {
      if (matchesPreset(cur, preset)) return true;
      cur = cur.parentId !== null ? arena[cur.parentId] : undefined;
    }
    return false;
  }

  function walk(node: StorageNode, covered: boolean) {
    const selected = covered || matchesPreset(node, preset);
    if (node.isDir) {
      if (selected && !totals.has(node.id)) totals.set(node.id, { bytes: 0, files: 0 });
      for (const childId of node.childrenIds) {
        const child = arena[childId];
        if (child) walk(child, selected);
      }
    } else if (selected) {
      let cur: StorageNode | undefined = node;
      while (cur) {
        const entry = totals.get(cur.id) ?? { bytes: 0, files: 0 };
        entry.bytes += node.sizeBytes;
        entry.files += 1;
        totals.set(cur.id, entry);
        if (cur.id === rootNode.id) break;
        cur = cur.parentId !== null ? arena[cur.parentId] : undefined;
      }
    }
  }

  walk(rootNode, hasMatchingAncestor(rootNode));
  return totals;
}

function collectFiles(rootNode: StorageNode, filtered: Map<number, { bytes: number; files: number }> | null): StorageNode[] {
  const out: StorageNode[] = [];
  function walk(node: StorageNode) {
    if (filtered && !filtered.has(node.id)) return;
    if (!node.isDir) {
      out.push(node);
      return;
    }
    for (const childId of node.childrenIds) {
      const child = arena[childId];
      if (child) walk(child);
    }
  }
  walk(rootNode);
  return out;
}

function computeCategoryTotals(files: StorageNode[]): Record<FileCategory, number> {
  const totals: Record<FileCategory, number> = {
    apps: 0, media: 0, documents: 0, dev: 0,
    system: 0, cache: 0, archives: 0, other: 0,
  };
  for (const file of files) {
    totals[file.category] += file.sizeBytes;
  }
  return totals;
}

function buildBreadcrumb(parent: StorageNode): StorageBreadcrumb[] {
  const trail: StorageBreadcrumb[] = [];
  let cur: StorageNode | null = parent;
  while (cur) {
    trail.unshift({ id: cur.id, name: cur.name, sizeBytes: cur.sizeBytes });
    cur = cur.parentId === null ? null : physicalNode(cur.parentId);
  }
  return trail;
}

export function getMockDrive(): Omit<DriveInfo, "id"> {
  return {
    model: "Samsung SSD 990 PRO",
    mountPoint,
    fileSystem: "NTFS",
    totalBytes: totalDriveBytes,
    freeBytes: totalDriveBytes - root.sizeBytes,
    smartHealthPct: 98,
    smartStatus: "Healthy",
  };
}

export function getStorageSubtree(
  drive: string,
  nodeId: number,
  maxDepth = 2,
  minRatio = 0.003,
  options?: {
    maxNodes?: number;
    groupBy?: StorageGroupBy;
    filterPreset?: StorageFilterPreset;
  },
): StorageSubtreeResponse {
  checkDrive(drive);
  if (!Number.isInteger(maxDepth) || maxDepth < 0 || !Number.isFinite(minRatio) || minRatio < 0 || minRatio > 1) {
    throw new Error("Invalid mock subtree depth or minimum ratio.");
  }

  const groupBy: StorageGroupBy = options?.groupBy ?? "folders";
  const filterPreset: StorageFilterPreset = options?.filterPreset ?? "all";
  const maxNodes = Math.max(10, options?.maxNodes ?? 320);
  const clampedDepth = Math.min(Math.max(maxDepth, 1), 3);

  const synthetic = syntheticGroups.get(nodeId);
  if (synthetic) {
    const parent = physicalNode(synthetic.parentId);
    const breadcrumb = buildBreadcrumb(parent);
    const members = synthetic.memberIds
      .map((id) => arena[id])
      .filter((n): n is StorageNode => Boolean(n))
      .sort((a, b) => b.sizeBytes - a.sizeBytes);
    const totalBytes = members.reduce((s, n) => s + n.sizeBytes, 0);
    const totalFiles = members.reduce((s, n) => s + n.fileCount, 0);
    const name = synthetic.kind === "metric" ? synthetic.key : "Other / Small files";
    const category: FileCategory = synthetic.kind === "metric" ? synthetic.category : "other";
    const groupRoot: StorageNode = {
      id: nodeId,
      parentId: parent.id,
      name,
      isDir: true,
      category,
      sizeBytes: totalBytes,
      fileCount: totalFiles,
      childrenIds: members.slice(0, 60).map((m) => m.id),
    };
    breadcrumb.push({ id: nodeId, name, sizeBytes: totalBytes });
    const nodes: StorageNode[] = [
      groupRoot,
      ...members.slice(0, 60).map((m) => ({ ...m, parentId: nodeId, childrenIds: [] })),
    ];
    const allFiles = members.flatMap((m) => (m.isDir ? collectFiles(m, null) : [m]));
    return {
      rootId: nodeId,
      breadcrumb,
      nodes,
      totalDriveBytes,
      categoryTotals: computeCategoryTotals(allFiles),
    };
  }

  const target = physicalNode(nodeId);
  const filtered = buildFilteredTotals(target, filterPreset);
  const files = collectFiles(target, filtered);
  const categoryTotals = computeCategoryTotals(files);
  const breadcrumb = buildBreadcrumb(target);

  const effectiveSize = (n: StorageNode) => filtered ? (filtered.get(n.id)?.bytes ?? 0) : n.sizeBytes;
  const effectiveFiles = (n: StorageNode) => filtered ? (filtered.get(n.id)?.files ?? 0) : n.fileCount;

  const rootTotalBytes = effectiveSize(target);
  const rootTotalFiles = effectiveFiles(target);
  breadcrumb[breadcrumb.length - 1] = { id: target.id, name: target.name, sizeBytes: rootTotalBytes };

  // Pivot modes: category, extension, age
  if (groupBy !== "folders" && target.isDir) {
    const buckets = new Map<string, { bytes: number; files: number; ids: number[]; category: FileCategory }>();
    for (const file of files) {
      const label = metricLabel(groupBy, file);
      const bucket = buckets.get(label) ?? {
        bytes: 0,
        files: 0,
        ids: [],
        category: groupBy === "category" ? file.category : "other",
      };
      bucket.bytes += file.sizeBytes;
      bucket.files += 1;
      bucket.ids.push(file.id);
      buckets.set(label, bucket);
    }

    const sortedBuckets = [...buckets.entries()].sort((a, b) => b[1].bytes - a[1].bytes);
    const nodes: StorageNode[] = [];
    const rootClone: StorageNode = {
      ...target,
      sizeBytes: rootTotalBytes,
      fileCount: rootTotalFiles,
      childrenIds: [],
    };

    for (const [key, data] of sortedBuckets.slice(0, 40)) {
      const gid = nextSyntheticId++;
      syntheticGroups.set(gid, {
        kind: "metric",
        parentId: target.id,
        mode: groupBy,
        key,
        memberIds: data.ids,
        category: data.category,
        filterPreset,
      });
      rootClone.childrenIds.push(gid);
      nodes.push({
        id: gid,
        parentId: target.id,
        name: key,
        isDir: true,
        category: data.category,
        sizeBytes: data.bytes,
        fileCount: data.files,
        childrenIds: [],
      });
    }

    return {
      rootId: target.id,
      breadcrumb,
      nodes: [rootClone, ...nodes],
      totalDriveBytes,
      categoryTotals,
    };
  }

  // Standard folders mode
  const nodes: StorageNode[] = [];
  const threshold = rootTotalBytes * minRatio;

  function visit(node: StorageNode, parentId: number | null, remainingDepth: number) {
    if (nodes.length >= maxNodes) return;
    const sizeBytes = effectiveSize(node);
    const fileCount = effectiveFiles(node);

    if (remainingDepth <= 0 || !node.isDir) {
      nodes.push({ ...node, parentId, sizeBytes, fileCount, childrenIds: [] });
      return;
    }

    const rawChildren = node.childrenIds
      .map((id) => arena[id])
      .filter((c): c is StorageNode => Boolean(c) && (!filtered || filtered.has(c!.id)))
      .sort((a, b) => effectiveSize(b) - effectiveSize(a));

    const visible: StorageNode[] = [];
    const small: StorageNode[] = [];

    for (const child of rawChildren) {
      if (visible.length < 60 && (minRatio === 0 || effectiveSize(child) >= threshold || rawChildren.length <= 2)) {
        visible.push(child);
      } else {
        small.push(child);
      }
    }

    const childrenIds = visible.map((c) => c.id);
    let smallGroupNode: StorageNode | null = null;
    if (small.length >= 2) {
      const gid = nextSyntheticId++;
      syntheticGroups.set(gid, {
        kind: "small",
        parentId: node.id,
        memberIds: small.map((s) => s.id),
        filterPreset,
      });
      smallGroupNode = {
        id: gid,
        parentId: node.id,
        name: "Other / Small files",
        isDir: true,
        category: "other",
        sizeBytes: small.reduce((s, c) => s + effectiveSize(c), 0),
        fileCount: small.reduce((s, c) => s + effectiveFiles(c), 0),
        childrenIds: small.map((s) => s.id),
      };
      childrenIds.push(gid);
    } else if (small.length === 1) {
      visible.push(small[0]);
      childrenIds.push(small[0].id);
    }

    nodes.push({ ...node, parentId, sizeBytes, fileCount, childrenIds });
    for (const child of visible) {
      visit(child, node.id, remainingDepth - 1);
    }
    if (smallGroupNode && nodes.length < maxNodes) {
      nodes.push(smallGroupNode);
    }
  }

  visit(target, target.parentId, clampedDepth);

  return {
    rootId: target.id,
    breadcrumb,
    nodes,
    totalDriveBytes,
    categoryTotals,
  };
}

let scanTimer: ReturnType<typeof setInterval> | undefined;
let hasScannedOnce = false;
let mockCachedSummary: CachedDriveSummary | null = null;

function saveMockCache(durationMs: number, method: "mft" | "usn") {
  mockCachedSummary = {
    drive: mountPoint,
    rootId: root.id,
    totalBytes: root.sizeBytes,
    durationMs,
    method,
    scannedAtUnix: Math.floor(Date.now() / 1000),
  };
}

export function listCachedDrives(): CachedDriveSummary[] {
  return mockCachedSummary ? [{ ...mockCachedSummary }] : [];
}

export function loadCachedDrive(drive: string): CachedDriveSummary {
  checkDrive(drive);
  if (!mockCachedSummary) {
    throw new Error("No saved scan cache for this drive.");
  }
  hasScannedOnce = true;
  return { ...mockCachedSummary };
}

export function scanDrive(
  drive: string,
  onEvent: (event: StorageScanEvent) => void,
  forceFull = false,
) {
  checkDrive(drive);
  cancelScan(drive);
  const started = Date.now();
  const { fileCount, sizeBytes } = root;

  if (hasScannedOnce && !forceFull) {
    // Fast USN delta sync simulation
    scanTimer = setInterval(() => {
      cancelScan(drive);
      const durationMs = Math.max(38, Date.now() - started);
      saveMockCache(durationMs, "usn");
      onEvent({
        type: "complete",
        rootId: root.id,
        totalBytes: sizeBytes,
        durationMs,
        method: "usn",
      });
    }, 45);
    return;
  }

  let steps = 0;
  scanTimer = setInterval(() => {
    steps++;
    if (steps >= 5) {
      cancelScan(drive);
      hasScannedOnce = true;
      const durationMs = Date.now() - started;
      saveMockCache(durationMs, "mft");
      onEvent({
        type: "complete",
        rootId: root.id,
        totalBytes: sizeBytes,
        durationMs,
        method: "mft",
      });
      return;
    }
    onEvent({
      type: "progress",
      scannedFiles: Math.floor((fileCount * steps) / 5),
      scannedBytes: Math.floor((sizeBytes * steps) / 5),
      method: "mft",
    });
  }, 85);
}

export function cancelScan(drive: string) {
  checkDrive(drive);
  clearInterval(scanTimer);
  scanTimer = undefined;
}

export function evictDriveIndex(drive: string) {
  checkDrive(drive);
  hasScannedOnce = false;
  syntheticGroups.clear();
}

export function revealInExplorer(path: string) {
  if (!/^c:\\/i.test(path)) throw new Error(`Unknown mock path: ${path}`);
}

export function rescanFolder(drive: string, nodeId: number): StorageSubtreeResponse {
  checkDrive(drive);
  const node = arena[nodeId];
  if (node?.isDir) recalculate(node);
  return getStorageSubtree(drive, arena[nodeId] ? nodeId : root.id);
}

export function moveToRecycleBin(drive: string, nodeId: number): StorageSubtreeResponse {
  checkDrive(drive);
  const node = physicalNode(nodeId);
  if (node.parentId === null) throw new Error("The mock drive root cannot be recycled.");

  function remove(entry: StorageNode) {
    for (const childId of entry.childrenIds) {
      const child = arena[childId];
      if (child) remove(child);
    }
    arena[entry.id] = undefined;
  }

  const parent = physicalNode(node.parentId);
  parent.childrenIds = parent.childrenIds.filter((id) => id !== nodeId);
  remove(node);
  syntheticGroups.clear();

  let ancestor: StorageNode | null = parent;
  while (ancestor) {
    recalculate(ancestor);
    ancestor = ancestor.parentId === null ? null : physicalNode(ancestor.parentId);
  }
  return getStorageSubtree(drive, parent.id);
}

export function moveManyToRecycleBin(drive: string, nodeIds: number[]): StorageSubtreeResponse {
  checkDrive(drive);
  let lastParentId = root.id;
  for (const id of nodeIds) {
    const node = arena[id];
    if (!node || node.parentId === null) continue;
    lastParentId = node.parentId;
    moveToRecycleBin(drive, id);
  }
  return getStorageSubtree(drive, arena[lastParentId] ? lastParentId : root.id);
}

export function getBloatSummary(drive: string): BloatSummary {
  checkDrive(drive);

  function buildBucket(preset: Exclude<StorageFilterPreset, "all">, stopOnMatch: boolean): BloatBucket {
    const matched: StorageNode[] = [];
    function walk(node: StorageNode) {
      if (matchesPreset(node, preset)) {
        matched.push(node);
        if (stopOnMatch) return;
      }
      for (const childId of node.childrenIds) {
        const child = arena[childId];
        if (child) walk(child);
      }
    }
    walk(root);
    matched.sort((a, b) => b.sizeBytes - a.sizeBytes);
    return {
      totalBytes: matched.reduce((s, n) => s + n.sizeBytes, 0),
      itemCount: matched.length,
      topNodes: matched.slice(0, 15).map((n) => ({ ...n })),
    };
  }

  return {
    devCaches: buildBucket("dev_caches", true),
    tempCaches: buildBucket("temp_caches", true),
    largeFiles: buildBucket("large_1gb", false),
    staleFiles: buildBucket("stale_6mo", false),
  };
}

export function searchStorage(
  drive: string,
  rootId: number,
  query: string,
  limit = 50,
): StorageSearchResponse {
  checkDrive(drive);
  const needle = query.trim().toLowerCase();
  if (!needle) return { hits: [], truncated: false };

  const synthetic = syntheticGroups.get(rootId);
  const startNode = synthetic ? physicalNode(synthetic.parentId) : (arena[rootId] ?? root);
  const matched: StorageNode[] = [];

  function buildPath(node: StorageNode): string {
    const parts: string[] = [];
    let cur: StorageNode | undefined = node;
    while (cur) {
      parts.unshift(cur.name);
      cur = cur.parentId === null ? undefined : arena[cur.parentId];
    }
    return parts.join("\\").replace("\\\\", "\\");
  }

  function walk(node: StorageNode) {
    if (node.id !== startNode.id && node.name.toLowerCase().includes(needle)) {
      matched.push(node);
    }
    for (const childId of node.childrenIds) {
      const child = arena[childId];
      if (child) walk(child);
    }
  }

  walk(startNode);
  matched.sort((a, b) => b.sizeBytes - a.sizeBytes);
  const truncated = matched.length > limit;
  const hits: StorageSearchHit[] = matched.slice(0, limit).map((node) => ({
    node: { ...node },
    path: buildPath(node),
  }));

  return { hits, truncated };
}
