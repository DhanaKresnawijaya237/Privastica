import { create } from "zustand";
import type { FileCategory, StorageNode, StorageScanEvent, StorageSubtreeResponse } from "../contracts/storage";

type ScanStatus = "idle" | "scanning" | "complete" | "error";

interface StorageState {
  selectedDrive: string | null;
  scanStatus: ScanStatus;
  scanProgress: Extract<StorageScanEvent, { type: "progress" }> | null;
  scanResult: Extract<StorageScanEvent, { type: "complete" }> | null;
  scanError: string | null;
  subtree: StorageSubtreeResponse | null;
  breadcrumb: StorageSubtreeResponse["breadcrumb"];
  selectedNode: StorageNode | null;
  categoryFilter: FileCategory | null;
  selectDrive: (drive: string) => void;
  beginScan: () => void;
  applyScanEvent: (event: StorageScanEvent) => void;
  resetScan: () => void;
  setSubtree: (subtree: StorageSubtreeResponse) => void;
  selectNode: (node: StorageNode | null) => void;
  setCategoryFilter: (category: FileCategory | null) => void;
}

const scanIdle = { scanStatus: "idle", scanProgress: null, scanResult: null, scanError: null } as const;
const emptyView = { subtree: null, breadcrumb: [], selectedNode: null };

export const useStorageStore = create<StorageState>((set) => ({
  ...scanIdle,
  ...emptyView,
  selectedDrive: null,
  categoryFilter: null,
  selectDrive: (drive) => set((state) => state.selectedDrive === drive ? state : {
    ...scanIdle, ...emptyView, selectedDrive: drive, categoryFilter: null,
  }),
  beginScan: () => set({ ...scanIdle, scanStatus: "scanning" }),
  applyScanEvent: (event) => {
    switch (event.type) {
      case "progress":
        set({ scanStatus: "scanning", scanProgress: event });
        break;
      case "complete":
        set({ scanStatus: "complete", scanResult: event });
        break;
      case "error":
        set({ scanStatus: "error", scanError: event.message });
        break;
    }
  },
  resetScan: () => set(scanIdle),
  setSubtree: (subtree) => set({ subtree, breadcrumb: subtree.breadcrumb, selectedNode: null }),
  selectNode: (selectedNode) => set({ selectedNode }),
  setCategoryFilter: (categoryFilter) => set({ categoryFilter }),
}));
