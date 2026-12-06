import type { FileCategory } from "../../contracts/storage";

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
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let unit = 0;
  while (bytes >= 1000 && unit < units.length - 1) {
    bytes /= 1000;
    unit++;
  }
  return `${bytes.toFixed(unit === 0 || bytes >= 100 ? 0 : 1)} ${units[unit]}`;
}

export function formatShare(bytes: number, total: number) {
  if (total <= 0 || bytes <= 0) return "0%";
  const share = bytes / total * 100;
  return share < 0.1 ? "<0.1%" : `${share.toFixed(1)}%`;
}

export const formatCount = new Intl.NumberFormat();

// The slash in this IPC label cannot occur in a Windows filename.
export const isSmallFilesGroup = (name: string) => name === "Other / Small files";
