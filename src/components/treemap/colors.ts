import { SYNTHETIC_START, type FileCategory, type StorageNode, type StorageSubtreeResponse } from "../../contracts/storage";

export const categories = {
  apps: { label: "Apps", fill: "#29445d", accent: "#8bb5d7" },
  dev: { label: "Dev", fill: "#3c385c", accent: "#aea1d9" },
  media: { label: "Media", fill: "#234b50", accent: "#81c9cb" },
  cache: { label: "Cache", fill: "#51432c", accent: "#d1b177" },
  archives: { label: "Archives", fill: "#49384e", accent: "#c5a3cc" },
  documents: { label: "Documents", fill: "#35483d", accent: "#9abcaa" },
  system: { label: "System", fill: "#38424f", accent: "#a1b1c5" },
  other: { label: "Other", fill: "#343b44", accent: "#a8b2bf" },
} satisfies Record<FileCategory, { label: string; fill: string; accent: string }>;

export const categoryKeys = Object.keys(categories) as FileCategory[];

export function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let unit = 0;
  let value = bytes;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  return `${value.toFixed(unit === 0 || value >= 100 ? 0 : 1)} ${units[unit]}`;
}

export function formatShare(bytes: number, total: number) {
  if (total <= 0 || bytes <= 0) return "0%";
  const share = (bytes / total) * 100;
  return share < 0.1 ? "<0.1%" : `${share.toFixed(1)}%`;
}

export function formatDuration(ms: number) {
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function formatAge(modifiedUnix?: number): string {
  if (!modifiedUnix || modifiedUnix <= 0) return "—";
  const nowSec = Math.floor(Date.now() / 1000);
  const diffSec = Math.max(0, nowSec - modifiedUnix);
  const days = Math.floor(diffSec / 86_400);
  if (days === 0) return "Today";
  if (days === 1) return "1d ago";
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  const years = (days / 365).toFixed(1).replace(/\.0$/, "");
  return `${years}yr ago`;
}

export const formatCount = new Intl.NumberFormat();

// The slash in this IPC label cannot occur in a Windows filename.
export const isSmallFilesGroup = (name: string) => name === "Other / Small files";

export const isSyntheticNode = (node: StorageNode, groupBy = "folders"): boolean =>
  isSmallFilesGroup(node.name)
  || node.id >= SYNTHETIC_START
  || (groupBy !== "folders" && node.isDir && node.parentId !== null && node.childrenIds.length === 0);

const protectedTrees = new Set([
  "windows",
  "recovery",
  "boot",
  "system volume information",
  "$recycle.bin",
  "efi",
]);

const protectedRoots = new Set([
  "program files",
  "program files (x86)",
  "programdata",
  "users",
  "pagefile.sys",
  "hiberfil.sys",
  "swapfile.sys",
  "bootmgr",
  "bootnxt",
]);

export function buildNodePath(
  node: StorageNode,
  subtree: StorageSubtreeResponse,
  nodes: ReadonlyMap<number, StorageNode>,
  drive: string,
  groupBy = "folders",
): string | null {
  if (isSmallFilesGroup(node.name) || node.id >= SYNTHETIC_START) return null;
  if (groupBy !== "folders" && node.parentId === subtree.rootId && node.isDir) return null;

  const suffix: string[] = [];
  let current = node;
  let hops = 0;
  while (current.id !== subtree.rootId) {
    suffix.unshift(current.name);
    const parent = current.parentId === null ? undefined : nodes.get(current.parentId);
    if (!parent || ++hops > 4) return null;
    current = parent;
  }
  const breadcrumbParts = subtree.breadcrumb
    .slice(1)
    .map(({ name }) => name)
    .filter((name) => !isSmallFilesGroup(name));

  // If the current root itself is a synthetic group, we can't safely reconstruct a physical path via breadcrumb alone
  if (subtree.rootId >= SYNTHETIC_START && node.id !== subtree.rootId) {
    return null;
  }

  const segments = [...breadcrumbParts, ...suffix];
  if (segments.some((name) => !name || /[\\/:*?"<>|\x00-\x1f]/.test(name) || name === "." || name === "..")) {
    return null;
  }
  const cleanDrive = drive.replace(/\\+$/, "");
  return segments.length ? `${cleanDrive}\\${segments.join("\\")}` : `${cleanDrive}\\`;
}

export function canRecycleNode(
  node: StorageNode,
  path: string | null,
  drive: string,
): boolean {
  if (!path || node.parentId === null || node.category === "system" || node.id >= SYNTHETIC_START) return false;
  const cleanDrive = drive.replace(/\\+$/, "");
  if (path.length <= cleanDrive.length + 1) return false;
  const relative = path.slice(cleanDrive.length + 1);
  const [first, ...remaining] = relative
    .toLowerCase()
    .split("\\")
    .map((part) => part.replace(/[. ]+$/, ""));
  return Boolean(first) && !protectedTrees.has(first) && (remaining.length > 0 || !protectedRoots.has(first));
}
