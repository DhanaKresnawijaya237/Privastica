export type FileCategory =
  | "apps" | "media" | "documents" | "dev" | "system"
  | "cache" | "archives" | "other";

// Matches SYNTHETIC_START in the Rust storage index.
export const SYNTHETIC_START = 2 ** 31;

export interface StorageNode {
  id: number;
  parentId: number | null;
  name: string;
  isDir: boolean;
  sizeBytes: number;
  fileCount: number;
  category: FileCategory;
  childrenIds: number[];
  modifiedUnix?: number;
}

export type ScanMethod = "mft" | "usn" | "walk";

export type StorageScanEvent =
  | { type: "progress"; scannedFiles: number; scannedBytes: number; method: ScanMethod }
  | { type: "complete"; rootId: number; totalBytes: number; durationMs: number; method: ScanMethod; fallbackReason?: string }
  | { type: "error"; message: string };

export interface StorageBreadcrumb {
  id: number;
  name: string;
  sizeBytes: number;
}

export interface StorageSubtreeResponse {
  rootId: number;
  breadcrumb: StorageBreadcrumb[];
  nodes: StorageNode[];
  totalDriveBytes: number;
  categoryTotals: Record<FileCategory, number>;
}

export type StorageGroupBy = "folders" | "category" | "extension" | "age";

export type StorageFilterPreset = "all" | "dev_caches" | "temp_caches" | "large_1gb" | "stale_6mo";

export interface BloatBucket {
  totalBytes: number;
  itemCount: number;
  topNodes: StorageNode[];
}

export interface BloatSummary {
  devCaches: BloatBucket;
  tempCaches: BloatBucket;
  largeFiles: BloatBucket;
  staleFiles: BloatBucket;
}

export interface StorageSearchHit {
  node: StorageNode;
  path: string;
}

export interface StorageSearchResponse {
  hits: StorageSearchHit[];
  truncated: boolean;
}

export interface CachedDriveSummary {
  drive: string;
  rootId: number;
  totalBytes: number;
  durationMs: number;
  method: ScanMethod;
  scannedAtUnix: number;
  fallbackReason?: string;
}
