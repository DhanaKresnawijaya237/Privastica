import { create } from "zustand";
import type { BlockResizeTarget } from "../components/treemap/resizableLayout";
import { SYNTHETIC_START } from "../contracts/storage";
import type {
  BloatSummary,
  FileCategory,
  ScanMethod,
  StorageFilterPreset,
  StorageGroupBy,
  StorageNode,
  StorageScanEvent,
  StorageSubtreeResponse,
} from "../contracts/storage";
import { cancelScan, getBloatSummary, getStorageSubtree, scanDrive } from "../services/ipc";

export type ScanStatus = "idle" | "scanning" | "complete" | "error";
export type ViewMode = "treemap" | "list" | "split";
export type DepthMode = "auto" | 1 | 2 | 3;

export interface DriveScanSummary {
  rootId: number;
  totalBytes: number;
  durationMs: number;
  method: ScanMethod;
  fallbackReason?: string;
}

interface StorageState {
  selectedDrive: string | null;
  activeScanDrive: string | null;
  scanStatus: ScanStatus;
  scanProgress: Extract<StorageScanEvent, { type: "progress" }> | null;
  scanResult: Extract<StorageScanEvent, { type: "complete" }> | null;
  scanError: string | null;
  scannedDrives: Record<string, DriveScanSummary>;

  subtree: StorageSubtreeResponse | null;
  breadcrumb: StorageSubtreeResponse["breadcrumb"];
  bloatSummary: BloatSummary | null;
  loadingSubtree: boolean;
  viewError: string;

  selectedNode: StorageNode | null;
  selectedIds: number[];
  hoveredNodeId: number | null;
  categoryFilter: FileCategory | null;
  groupBy: StorageGroupBy;
  filterPreset: StorageFilterPreset;
  depthMode: DepthMode;
  viewMode: ViewMode;

  excludedIds: number[];
  customLayoutTarget: BlockResizeTarget | null;
  inspectorWidth: number;
  inspectorCollapsed: boolean;
  driveStripExpanded: boolean | null;
  filtersExpanded: boolean;

  selectDrive: (drive: string) => void;
  startDriveScan: (drive: string, forceFull?: boolean) => void;
  stopDriveScan: () => Promise<void>;
  loadSubtree: (
    drive: string,
    nodeId: number,
    overrides?: { groupBy?: StorageGroupBy; filterPreset?: StorageFilterPreset; depthMode?: DepthMode },
  ) => Promise<void>;
  refreshBloatSummary: (drive: string) => Promise<void>;
  setSubtree: (subtree: StorageSubtreeResponse) => void;
  selectNode: (node: StorageNode | null) => void;
  toggleSelectNode: (node: StorageNode) => void;
  setSelectedIds: (ids: number[], primary?: StorageNode | null) => void;
  clearSelection: () => void;
  setHoveredNodeId: (id: number | null) => void;
  setCategoryFilter: (category: FileCategory | null) => void;
  setGroupBy: (groupBy: StorageGroupBy) => void;
  setFilterPreset: (preset: StorageFilterPreset) => void;
  setDepthMode: (depth: DepthMode) => void;
  setViewMode: (mode: ViewMode) => void;
  excludeNode: (id: number) => void;
  clearExcluded: () => void;
  setCustomLayoutTarget: (target: BlockResizeTarget | null) => void;
  resetCustomLayout: () => void;
  setInspectorWidth: (width: number) => void;
  toggleInspectorCollapsed: () => void;
  setDriveStripExpanded: (expanded: boolean | null) => void;
  toggleFiltersExpanded: () => void;
  setViewError: (error: string) => void;
}

// Module-level tokens survive page navigation so scans finish in the background.
let scanToken = 0;
let subtreeRequestToken = 0;

function lastRealRootId(state: StorageState): number {
  for (let i = state.breadcrumb.length - 1; i >= 0; i--) {
    if (state.breadcrumb[i].id < SYNTHETIC_START) return state.breadcrumb[i].id;
  }
  return state.subtree?.rootId ?? 0;
}

function depthForQuery(depthMode: DepthMode): number {
  return depthMode === "auto" ? 3 : depthMode;
}

export const useStorageStore = create<StorageState>((set, get) => ({
  selectedDrive: null,
  activeScanDrive: null,
  scanStatus: "idle",
  scanProgress: null,
  scanResult: null,
  scanError: null,
  scannedDrives: {},

  subtree: null,
  breadcrumb: [],
  bloatSummary: null,
  loadingSubtree: false,
  viewError: "",

  selectedNode: null,
  selectedIds: [],
  hoveredNodeId: null,
  categoryFilter: null,
  groupBy: "folders",
  filterPreset: "all",
  depthMode: "auto",
  viewMode: "treemap",

  excludedIds: [],
  customLayoutTarget: null,
  inspectorWidth: 310,
  inspectorCollapsed: false,
  driveStripExpanded: null,
  filtersExpanded: true,

  selectDrive: (drive) => {
    const state = get();
    if (state.selectedDrive === drive) return;
    const cached = state.scannedDrives[drive];
    subtreeRequestToken++;
    set({
      selectedDrive: drive,
      scanStatus: state.activeScanDrive === drive ? "scanning" : cached ? "complete" : "idle",
      scanProgress: state.activeScanDrive === drive ? state.scanProgress : null,
      scanResult: cached ? { type: "complete", ...cached } : null,
      scanError: null,
      subtree: null,
      breadcrumb: [],
      bloatSummary: null,
      loadingSubtree: false,
      viewError: "",
      selectedNode: null,
      selectedIds: [],
      hoveredNodeId: null,
      categoryFilter: null,
      filterPreset: "all",
      groupBy: "folders",
      excludedIds: [],
      customLayoutTarget: null,
    });
    if (cached && state.activeScanDrive !== drive) {
      void get().loadSubtree(drive, cached.rootId);
      void get().refreshBloatSummary(drive);
    }
  },

  startDriveScan: (drive, forceFull = false) => {
    const state = get();
    if (state.activeScanDrive) return;
    const myToken = ++scanToken;
    subtreeRequestToken++;

    set({
      selectedDrive: drive,
      activeScanDrive: drive,
      scanStatus: "scanning",
      scanProgress: null,
      scanError: null,
      viewError: "",
      excludedIds: [],
      customLayoutTarget: null,
    });

    void scanDrive(
      drive,
      (event) => {
        if (myToken !== scanToken) return;
        const latest = get();
        const isCurrentDrive = latest.selectedDrive === drive;

        if (event.type === "progress") {
          if (isCurrentDrive) {
            set({ scanStatus: "scanning", scanProgress: event });
          }
          return;
        }

        if (event.type === "complete") {
          const summary: DriveScanSummary = {
            rootId: event.rootId,
            totalBytes: event.totalBytes,
            durationMs: event.durationMs,
            method: event.method,
            fallbackReason: event.fallbackReason,
          };
          set((prev) => ({
            activeScanDrive: prev.activeScanDrive === drive ? null : prev.activeScanDrive,
            scannedDrives: { ...prev.scannedDrives, [drive]: summary },
            ...(prev.selectedDrive === drive
              ? { scanStatus: "complete", scanProgress: null, scanResult: event, scanError: null }
              : {}),
          }));
          if (get().selectedDrive === drive) {
            void get().loadSubtree(drive, event.rootId);
            void get().refreshBloatSummary(drive);
          }
          return;
        }

        if (event.type === "error") {
          set((prev) => ({
            activeScanDrive: prev.activeScanDrive === drive ? null : prev.activeScanDrive,
            ...(prev.selectedDrive === drive
              ? { scanStatus: "error", scanProgress: null, scanError: event.message }
              : {}),
          }));
        }
      },
      { forceFull },
    ).catch((error: unknown) => {
      if (myToken !== scanToken) return;
      set((prev) => ({
        activeScanDrive: prev.activeScanDrive === drive ? null : prev.activeScanDrive,
        ...(prev.selectedDrive === drive
          ? { scanStatus: "error", scanProgress: null, scanError: String(error) }
          : {}),
      }));
    });
  },

  stopDriveScan: async () => {
    const drive = get().activeScanDrive;
    if (!drive) return;
    scanToken++;
    const cached = get().scannedDrives[drive];
    set({
      activeScanDrive: null,
      scanStatus: cached ? "complete" : "idle",
      scanProgress: null,
    });
    try {
      await cancelScan(drive);
    } catch (error) {
      if (get().selectedDrive === drive) {
        set({ viewError: String(error) });
      }
    }
  },

  loadSubtree: async (drive, nodeId, overrides) => {
    const request = ++subtreeRequestToken;
    const state = get();
    const groupBy = overrides?.groupBy ?? state.groupBy;
    const filterPreset = overrides?.filterPreset ?? state.filterPreset;
    const depthMode = overrides?.depthMode ?? state.depthMode;
    const maxDepth = depthForQuery(depthMode);

    set({ loadingSubtree: true, viewError: "" });
    try {
      const view = await getStorageSubtree(drive, nodeId, maxDepth, 0.0025, {
        maxNodes: 420,
        groupBy,
        filterPreset,
      });
      if (request !== subtreeRequestToken || get().selectedDrive !== drive) return;
      set({
        subtree: view,
        breadcrumb: view.breadcrumb,
        loadingSubtree: false,
        selectedNode: null,
        selectedIds: [],
        hoveredNodeId: null,
        customLayoutTarget: null,
      });
    } catch (error) {
      if (request !== subtreeRequestToken || get().selectedDrive !== drive) return;
      const message = String(error);
      if (message.includes("Scan this drive first")) {
        set((prev) => {
          const nextScanned = { ...prev.scannedDrives };
          delete nextScanned[drive];
          return {
            scannedDrives: nextScanned,
            scanStatus: "idle",
            subtree: null,
            breadcrumb: [],
            bloatSummary: null,
            loadingSubtree: false,
            viewError: "",
          };
        });
        return;
      }
      set({ loadingSubtree: false, viewError: message });
    }
  },

  refreshBloatSummary: async (drive) => {
    try {
      const summary = await getBloatSummary(drive);
      if (get().selectedDrive === drive) {
        set({ bloatSummary: summary });
      }
    } catch {
      // Non-fatal: bloat summary is an enhancement strip
    }
  },

  setSubtree: (subtree) => set({
    subtree,
    breadcrumb: subtree.breadcrumb,
    selectedNode: null,
    selectedIds: [],
    hoveredNodeId: null,
    customLayoutTarget: null,
  }),

  selectNode: (selectedNode) => set({
    selectedNode,
    selectedIds: selectedNode ? [selectedNode.id] : [],
  }),

  toggleSelectNode: (node) => set((state) => {
    const exists = state.selectedIds.includes(node.id);
    if (exists) {
      const nextIds = state.selectedIds.filter((id) => id !== node.id);
      const nextPrimary = nextIds.length > 0
        ? (state.subtree?.nodes.find((n) => n.id === nextIds[nextIds.length - 1]) ?? null)
        : null;
      return { selectedIds: nextIds, selectedNode: nextPrimary };
    }
    return {
      selectedIds: [...state.selectedIds, node.id],
      selectedNode: node,
    };
  }),

  setSelectedIds: (ids, primary) => set((state) => ({
    selectedIds: ids,
    selectedNode: primary !== undefined
      ? primary
      : (ids.length > 0 ? state.subtree?.nodes.find((n) => n.id === ids[ids.length - 1]) ?? null : null),
  })),

  clearSelection: () => set({ selectedNode: null, selectedIds: [] }),

  setHoveredNodeId: (hoveredNodeId) => set({ hoveredNodeId }),

  setCategoryFilter: (categoryFilter) => set({ categoryFilter }),

  setGroupBy: (groupBy) => {
    const state = get();
    if (state.groupBy === groupBy) return;
    set({
      groupBy,
      excludedIds: [],
      categoryFilter: null,
      selectedNode: null,
      selectedIds: [],
      hoveredNodeId: null,
      customLayoutTarget: null,
    });
    if (state.selectedDrive && state.subtree) {
      const targetId = state.subtree.rootId >= SYNTHETIC_START ? lastRealRootId(state) : state.subtree.rootId;
      void get().loadSubtree(state.selectedDrive, targetId, { groupBy });
    }
  },

  setFilterPreset: (filterPreset) => {
    const state = get();
    if (state.filterPreset === filterPreset) return;
    set({
      filterPreset,
      excludedIds: [],
      categoryFilter: null,
      selectedNode: null,
      selectedIds: [],
      hoveredNodeId: null,
      customLayoutTarget: null,
    });
    if (state.selectedDrive && state.subtree) {
      const targetId = state.subtree.rootId >= SYNTHETIC_START ? lastRealRootId(state) : state.subtree.rootId;
      void get().loadSubtree(state.selectedDrive, targetId, { filterPreset });
    }
  },

  setDepthMode: (depthMode) => {
    const state = get();
    if (state.depthMode === depthMode) return;
    set({ depthMode });
    if (state.selectedDrive && state.subtree) {
      void get().loadSubtree(state.selectedDrive, state.subtree.rootId, { depthMode });
    }
  },

  setViewMode: (viewMode) => set({ viewMode }),

  excludeNode: (id) => set((state) => (
    state.excludedIds.includes(id)
      ? state
      : {
          excludedIds: [...state.excludedIds, id],
          selectedIds: state.selectedIds.filter((sid) => sid !== id),
          selectedNode: state.selectedNode?.id === id ? null : state.selectedNode,
          customLayoutTarget: state.customLayoutTarget?.nodeId === id ? null : state.customLayoutTarget,
        }
  )),

  clearExcluded: () => set({ excludedIds: [], customLayoutTarget: null }),

  setCustomLayoutTarget: (customLayoutTarget) => set({ customLayoutTarget }),

  resetCustomLayout: () => set({ customLayoutTarget: null }),

  setInspectorWidth: (width) => set({ inspectorWidth: Math.max(240, Math.min(480, Math.round(width))) }),

  toggleInspectorCollapsed: () => set((state) => ({ inspectorCollapsed: !state.inspectorCollapsed })),

  setDriveStripExpanded: (driveStripExpanded) => set({ driveStripExpanded }),

  toggleFiltersExpanded: () => set((state) => ({ filtersExpanded: !state.filtersExpanded })),

  setViewError: (viewError) => set({ viewError }),
}));
