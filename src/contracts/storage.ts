export type FileCategory =
  | "apps" | "media" | "documents" | "dev" | "system"
  | "cache" | "archives" | "other";

export interface StorageNode {
  id: number;
  parentId: number | null;
  name: string;
  isDir: boolean;
  sizeBytes: number;
  fileCount: number;
  category: FileCategory;
  childrenIds: number[];
}

export type ScanMethod = "mft" | "walk";

export type StorageScanEvent =
  | { type: "progress"; scannedFiles: number; scannedBytes: number; method: ScanMethod }
  | { type: "complete"; rootId: number; totalBytes: number; durationMs: number; method: ScanMethod }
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
}
