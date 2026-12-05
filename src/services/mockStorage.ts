import type { FileCategory, StorageBreadcrumb, StorageNode, StorageScanEvent, StorageSubtreeResponse } from "../contracts/storage";
import type { DriveInfo } from "../contracts/system";

const mountPoint = "C:\\";
const totalDriveBytes = 1_000_204_886_016;
const mib = 1024 ** 2;
const gib = 1024 ** 3;
const arena: StorageNode[] = [];
const groups = new Map<number, StorageNode>();

function addNode(
  parent: StorageNode | null,
  name: string,
  category: FileCategory,
  sizeBytes?: number,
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
  };
  arena.push(node);
  parent?.childrenIds.push(node.id);
  return node;
}

const root = addNode(null, mountPoint, "system");
const programFiles = addNode(root, "Program Files", "apps");
const steam = addNode(programFiles, "Steam", "apps");
addNode(steam, "Flight Simulator.pak", "apps", 140 * gib);
addNode(steam, "Baldur's Gate 3.pak", "apps", 121 * gib);
addNode(steam, "Forza Horizon 5.pak", "apps", 98 * gib);
const ollama = addNode(programFiles, "Ollama", "apps");
addNode(ollama, "qwen2.5-32b.gguf", "apps", 19 * gib);
addNode(ollama, "llama3.1-8b.gguf", "apps", 4800 * mib);
const vscode = addNode(programFiles, "VS Code", "dev");
addNode(vscode, "resources.pak", "dev", 460 * mib);
addNode(vscode, "Code.exe", "dev", 170 * mib);
const users = addNode(root, "Users", "documents");
const videos = addNode(users, "Videos", "media");
addNode(videos, "Capture archive.zip", "archives", 52 * gib);
addNode(videos, "Weekend footage.mp4", "media", 16 * gib);
const projects = addNode(users, "Projects", "dev");
addNode(projects, "dev-vm.vhdx", "dev", 25 * gib);
const cache = addNode(users, "AppData Cache", "cache");
addNode(cache, "shader-cache.bin", "cache", 940 * mib);
for (let index = 0; index < 240; index++) {
  addNode(cache, `cache-${String(index + 1).padStart(3, "0")}.tmp`, "cache", 4096 * (1 + index % 29));
}
const windows = addNode(root, "Windows", "system");
addNode(windows, "WinSxS image.wim", "system", 20 * gib);
addNode(windows, "Recovery image.wim", "system", 8 * gib);
addNode(root, "pagefile.sys", "system", 6 * gib);

function recalculate(node: StorageNode) {
  const children = node.childrenIds.map((id) => arena[id]);
  children.sort((left, right) => right.sizeBytes - left.sizeBytes);
  node.childrenIds = children.map(({ id }) => id);
  node.sizeBytes = children.reduce((sum, child) => sum + child.sizeBytes, 0);
  node.fileCount = children.reduce((sum, child) => sum + child.fileCount, 0);
}

// Children are inserted after their parents, so directories can be totaled bottom-up.
for (const node of [...arena].reverse()) {
  if (node.isDir) recalculate(node);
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

function checkDrive(drive: string) {
  if (!/^c:\\?$/i.test(drive.trim())) throw new Error(`Unknown mock drive: ${drive}`);
}

function physicalNode(id: number): StorageNode {
  const node = arena[id];
  if (!node) throw new Error(`Unknown mock storage node: ${id}`);
  return node;
}

function visibleChildren(node: StorageNode, minRatio: number): StorageNode[] {
  const children = node.childrenIds.map(physicalNode);
  // When drilling into a group, expose its members without grouping them again.
  if (groups.has(node.id) || minRatio === 0) return children;

  const threshold = node.sizeBytes * minRatio;
  const firstSmall = children.findIndex((child) => child.sizeBytes < threshold);
  if (firstSmall < 0 || children.length - firstSmall < 2) return children;

  const small = children.slice(firstSmall);
  // Sorted siblings with the same cutoff count share the same members until the tree changes.
  const groupId = 1_000_000 + node.id * 1000 + small.length;
  const group: StorageNode = {
    id: groupId,
    parentId: node.id,
    name: "Other / Small files",
    isDir: true,
    category: "other",
    sizeBytes: small.reduce((sum, child) => sum + child.sizeBytes, 0),
    fileCount: small.reduce((sum, child) => sum + child.fileCount, 0),
    childrenIds: small.map(({ id }) => id),
  };
  groups.set(groupId, group);
  return [...children.slice(0, firstSmall), group].sort((left, right) => right.sizeBytes - left.sizeBytes);
}

export function getStorageSubtree(
  drive: string,
  nodeId: number,
  maxDepth = 2,
  minRatio = 0.003,
): StorageSubtreeResponse {
  checkDrive(drive);
  if (!Number.isInteger(maxDepth) || maxDepth < 0 || !Number.isFinite(minRatio) || minRatio < 0 || minRatio > 1) {
    throw new Error("Invalid mock subtree depth or minimum ratio.");
  }

  const subtree = groups.get(nodeId) ?? physicalNode(nodeId);
  const breadcrumb: StorageBreadcrumb[] = [];
  let ancestor: StorageNode | null = subtree;
  while (ancestor) {
    const { id, name, sizeBytes, parentId }: StorageNode = ancestor;
    breadcrumb.unshift({ id, name, sizeBytes });
    ancestor = parentId === null ? null : physicalNode(parentId);
  }

  const nodes: StorageNode[] = [];
  function visit(node: StorageNode, parentId: number | null, remainingDepth: number) {
    const children = remainingDepth > 0 ? visibleChildren(node, minRatio) : [];
    nodes.push({ ...node, parentId, childrenIds: children.map(({ id }) => id) });
    for (const child of children) visit(child, node.id, remainingDepth - 1);
  }
  visit(subtree, subtree.parentId, Math.min(maxDepth, 2));
  return { rootId: subtree.id, breadcrumb, nodes, totalDriveBytes };
}

let scanTimer: ReturnType<typeof setInterval> | undefined;

export function scanDrive(drive: string, onEvent: (event: StorageScanEvent) => void) {
  checkDrive(drive);
  cancelScan(drive);
  const started = Date.now();
  const { fileCount, sizeBytes } = root;
  let steps = 0;
  scanTimer = setInterval(() => {
    steps++;
    if (steps >= 5) {
      cancelScan(drive);
      onEvent({
        type: "complete", rootId: root.id, totalBytes: sizeBytes,
        durationMs: Date.now() - started, method: "walk",
      });
      return;
    }
    onEvent({
      type: "progress", scannedFiles: Math.floor(fileCount * steps / 5),
      scannedBytes: Math.floor(sizeBytes * steps / 5), method: "walk",
    });
  }, 100);
}

export function cancelScan(drive: string) {
  checkDrive(drive);
  clearInterval(scanTimer);
  scanTimer = undefined;
}

export function revealInExplorer(path: string) {
  if (!/^c:\\/i.test(path)) throw new Error(`Unknown mock path: ${path}`);
}

export function moveToRecycleBin(drive: string, nodeId: number): StorageSubtreeResponse {
  checkDrive(drive);
  const node = physicalNode(nodeId);
  if (node.parentId === null) throw new Error("The mock drive root cannot be recycled.");

  function remove(entry: StorageNode) {
    for (const childId of entry.childrenIds) remove(physicalNode(childId));
    delete arena[entry.id];
  }
  const parent = physicalNode(node.parentId);
  parent.childrenIds = parent.childrenIds.filter((id) => id !== nodeId);
  remove(node);
  groups.clear();
  let ancestor: StorageNode | null = parent;
  while (ancestor) {
    recalculate(ancestor);
    ancestor = ancestor.parentId === null ? null : physicalNode(ancestor.parentId);
  }
  return getStorageSubtree(drive, parent.id);
}
