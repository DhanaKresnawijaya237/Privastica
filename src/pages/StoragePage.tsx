import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { BloatRadarStrip, bloatPresetLabels } from "../components/treemap/BloatRadarStrip";
import { BreadcrumbBar } from "../components/treemap/BreadcrumbBar";
import { CanvasTreemap } from "../components/treemap/CanvasTreemap";
import { ContextMenu, type ContextMenuState } from "../components/treemap/ContextMenu";
import { DeleteConfirmModal, type DeleteItemSummary } from "../components/treemap/DeleteConfirmModal";
import { DriveStrip } from "../components/treemap/DriveStrip";
import { RankedListView } from "../components/treemap/RankedListView";
import { StorageInspector } from "../components/treemap/StorageInspector";
import { buildNodePath, canRecycleNode, isSmallFilesGroup } from "../components/treemap/colors";
import "../components/treemap/storage.css";
import { SYNTHETIC_START, type StorageNode, type StorageSearchHit, type StorageSubtreeResponse } from "../contracts/storage";
import type { DriveInfo } from "../contracts/system";
import {
  getStorageSubtree,
  moveManyToRecycleBin,
  moveToRecycleBin,
  rescanFolder,
  revealInExplorer,
  searchStorage,
  useMock,
} from "../services/ipc";
import { useStorageStore } from "../stores/storageStore";
import { useStaticSystemInfo } from "../stores/telemetryStore";
import { useUiStore } from "../stores/uiStore";

const noDrives: DriveInfo[] = [];

function childrenOf(node: StorageNode, nodes: ReadonlyMap<number, StorageNode>) {
  return node.childrenIds.flatMap((id) => {
    const child = nodes.get(id);
    return child ? [child] : [];
  });
}

interface RecycleJob {
  drive: string;
  nodeIds: number[];
  items: DeleteItemSummary[];
  view: StorageSubtreeResponse;
}

export default function StoragePage() {
  const drives = useStaticSystemInfo()?.drives ?? noDrives;
  const {
    selectedDrive,
    activeScanDrive,
    scanStatus,
    scanProgress,
    scanError,
    scannedDrives,
    cachedDrives,
    subtree,
    breadcrumb,
    bloatSummary,
    loadingSubtree,
    viewError,
    selectedNode,
    selectedIds,
    hoveredNodeId,
    categoryFilter,
    groupBy,
    filterPreset,
    depthMode,
    viewMode,
    excludedIds,
    customLayoutTarget,
    inspectorWidth,
    inspectorCollapsed,
    driveStripExpanded,
    filtersExpanded,
    selectDrive,
    refreshCachedDrives,
    restoreCachedDrive,
    startDriveScan,
    stopDriveScan,
    loadSubtree,
    refreshBloatSummary,
    setSubtree,
    selectNode,
    toggleSelectNode,
    setSelectedIds,
    clearSelection,
    setHoveredNodeId,
    setCategoryFilter,
    setGroupBy,
    setFilterPreset,
    setDepthMode,
    setViewMode,
    excludeNode,
    clearExcluded,
    setCustomLayoutTarget,
    resetCustomLayout,
    setInspectorWidth,
    toggleInspectorCollapsed,
    setDriveStripExpanded,
    toggleFiltersExpanded,
    setViewError,
  } = useStorageStore();

  const [query, setQuery] = useState("");
  const [searchHits, setSearchHits] = useState<StorageSearchHit[]>([]);
  const [searchTruncated, setSearchTruncated] = useState(false);
  const [searching, setSearching] = useState(false);

  const [contentsId, setContentsId] = useState<number | null>(null);
  const [smallGroupItems, setSmallGroupItems] = useState<{ id: number; items: StorageNode[] } | null>(null);
  const [smallGroupLoading, setSmallGroupLoading] = useState(false);

  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [notice, setNotice] = useState("");
  const [rescanning, setRescanning] = useState(false);

  const [recycleJob, setRecycleJob] = useState<RecycleJob | null>(null);
  const [recyclePending, setRecyclePending] = useState(false);
  const [recycleError, setRecycleError] = useState("");

  const [draggingSplit, setDraggingSplit] = useState(false);
  const [mainPaneWidth, setMainPaneWidth] = useState(960);
  const stageRef = useRef<HTMLDivElement>(null);
  const mainContentRef = useRef<HTMLDivElement>(null);
  const recyclingRef = useRef(false);

  // Track main stage width so Split view switches to side-by-side >= 920px and stacked < 920px
  useEffect(() => {
    const el = mainContentRef.current;
    if (!el) return;
    const update = () => {
      const next = Math.round(el.clientWidth);
      if (next > 0) setMainPaneWidth((prev) => (Math.abs(prev - next) >= 4 ? next : prev));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [subtree !== null, inspectorCollapsed]);

  // Clear local inspector sub-state whenever navigation/grouping/filter changes
  useEffect(() => {
    setContentsId(null);
    setSmallGroupItems(null);
  }, [subtree?.rootId, groupBy, filterPreset]);

  // Discover saved on-disk scan caches on mount
  useEffect(() => {
    void refreshCachedDrives();
  }, [refreshCachedDrives]);

  // Auto-select first valid drive (or first saved cached drive while WMI inventory loads)
  useEffect(() => {
    if (selectedDrive) return;
    const validDrives = drives.filter((d) => Boolean(d.mountPoint?.trim()) && d.totalBytes > 0);
    if (validDrives[0]) {
      selectDrive(validDrives[0].mountPoint);
      return;
    }
    const cachedKeys = Object.keys(cachedDrives);
    if (cachedKeys[0]) {
      selectDrive(cachedKeys[0]);
    }
  }, [drives, cachedDrives, selectDrive, selectedDrive]);

  // Auto-restore saved cache for selected drive when idle
  useEffect(() => {
    if (!selectedDrive || activeScanDrive === selectedDrive || subtree || loadingSubtree || scanStatus !== "idle") {
      return;
    }
    const key = selectedDrive.trim().match(/^([a-zA-Z])/)
      ? `${selectedDrive.trim()[0].toUpperCase()}:\\`
      : selectedDrive;
    if (cachedDrives[selectedDrive] || cachedDrives[key]) {
      void restoreCachedDrive(selectedDrive);
    }
  }, [selectedDrive, activeScanDrive, subtree, loadingSubtree, scanStatus, cachedDrives, restoreCachedDrive]);

  const nodes = useMemo(() => new Map(subtree?.nodes.map((node) => [node.id, node])), [subtree]);
  const root = subtree ? nodes.get(subtree.rootId) : undefined;

  const getPath = useCallback(
    (node: StorageNode) =>
      subtree && selectedDrive ? buildNodePath(node, subtree, nodes, selectedDrive, groupBy) : null,
    [subtree, selectedDrive, nodes, groupBy],
  );

  // Debounced global deep search (150ms)
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed || !selectedDrive || !subtree) {
      setSearchHits([]);
      setSearchTruncated(false);
      setSearching(false);
      return;
    }

    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      const searchRootId = subtree.rootId >= SYNTHETIC_START
        ? (breadcrumb[0]?.id ?? subtree.rootId)
        : subtree.rootId;
      void searchStorage(selectedDrive, searchRootId, trimmed, 50)
        .then((res) => {
          if (cancelled) return;
          setSearchHits(res.hits);
          setSearchTruncated(res.truncated);
          setSearching(false);
        })
        .catch(() => {
          if (cancelled) return;
          setSearchHits([]);
          setSearchTruncated(false);
          setSearching(false);
        });
    }, 150);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, selectedDrive, subtree, breadcrumb]);

  // Build set of node IDs matching deep search (including visible ancestors & Group-By buckets)
  const searchMatchIds = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return null;
    const set = new Set<number>();

    if (subtree) {
      for (const n of subtree.nodes) {
        if (n.id !== subtree.rootId && n.name.toLowerCase().includes(trimmed)) {
          set.add(n.id);
        }
      }
    }

    const hitCategories = new Set<string>();
    const hitExtensions = new Set<string>();
    for (const hit of searchHits) {
      set.add(hit.node.id);
      hitCategories.add(hit.node.category);
      const dot = hit.node.name.lastIndexOf(".");
      if (!hit.node.isDir && dot > 0) {
        hitExtensions.add(hit.node.name.slice(dot).toLowerCase());
      }
      let cur = nodes.get(hit.node.id);
      while (cur && cur.parentId !== null) {
        set.add(cur.parentId);
        cur = nodes.get(cur.parentId);
      }
      if (subtree && groupBy === "folders") {
        const hitLower = hit.path.toLowerCase();
        for (const n of subtree.nodes) {
          if (n.id === subtree.rootId) continue;
          const p = getPath(n);
          if (p && hitLower.startsWith(`${p.toLowerCase()}\\`)) {
            set.add(n.id);
          }
        }
      }
    }

    if (subtree && groupBy !== "folders" && searchHits.length > 0) {
      for (const n of subtree.nodes) {
        if (n.id === subtree.rootId) continue;
        if (groupBy === "category" && hitCategories.has(n.category)) {
          set.add(n.id);
        } else if (groupBy === "extension" && hitExtensions.has(n.name.toLowerCase())) {
          set.add(n.id);
        }
      }
    }

    return set;
  }, [query, searchHits, nodes, subtree, getPath, groupBy]);

  // On-demand ranked breakdown when clicking an "Other / Small files" tile
  useEffect(() => {
    if (!selectedDrive || !selectedNode || !isSmallFilesGroup(selectedNode.name)) {
      setSmallGroupLoading(false);
      return;
    }
    if (smallGroupItems?.id === selectedNode.id) return;
    const existing = childrenOf(selectedNode, nodes);
    if (existing.length > 0) {
      setSmallGroupItems({ id: selectedNode.id, items: existing });
      return;
    }

    let cancelled = false;
    setSmallGroupLoading(true);
    void getStorageSubtree(selectedDrive, selectedNode.id, 1, 0, { maxNodes: 100 })
      .then((res) => {
        if (cancelled) return;
        const items = res.nodes.filter((n) => n.id !== res.rootId).sort((a, b) => b.sizeBytes - a.sizeBytes);
        setSmallGroupItems({ id: selectedNode.id, items });
        setSmallGroupLoading(false);
      })
      .catch(() => {
        if (!cancelled) setSmallGroupLoading(false);
      });

    return () => { cancelled = true; };
  }, [selectedDrive, selectedNode, nodes, smallGroupItems?.id]);

  const busy = loadingSubtree || scanStatus === "scanning" || recyclePending || rescanning;

  const openFolder = useCallback((id: number) => {
    if (!selectedDrive || busy || recycleJob || id === subtree?.rootId) return;
    setContentsId(null);
    setNotice("");
    setContextMenu(null);
    void loadSubtree(selectedDrive, id);
  }, [selectedDrive, busy, recycleJob, subtree?.rootId, loadSubtree]);

  const goUp = useCallback(() => {
    const parent = breadcrumb[breadcrumb.length - 2];
    if (parent) openFolder(parent.id);
  }, [breadcrumb, openFolder]);

  // Keyboard shortcuts: Backspace to go Up, Escape to clear multi-select
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.repeat || useUiStore.getState().searchOpen) return;
      if (event.target instanceof HTMLElement && (event.target.isContentEditable
        || event.target.closest("input, textarea, select, [role='textbox']"))) return;

      if (event.key === "Backspace" && !event.altKey && !event.ctrlKey && !event.metaKey) {
        if (breadcrumb.length >= 2 && !recycleJob && !busy) {
          event.preventDefault();
          goUp();
        }
      } else if (event.key === "Escape" && selectedIds.length > 1 && !recycleJob) {
        clearSelection();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [breadcrumb.length, busy, clearSelection, goUp, recycleJob, selectedIds.length]);

  // Draggable vertical splitter
  function startSplitterDrag(event: ReactPointerEvent<HTMLDivElement>) {
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    setDraggingSplit(true);

    const onMove = (moveEvent: PointerEvent) => {
      const stage = stageRef.current;
      if (!stage) return;
      const bounds = stage.getBoundingClientRect();
      const desiredWidth = bounds.right - moveEvent.clientX;
      setInspectorWidth(desiredWidth);
    };
    const onUp = () => {
      setDraggingSplit(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  async function runAction(action: () => Promise<void>, successMessage: string) {
    try {
      await action();
      setNotice(successMessage);
    } catch (error) {
      setNotice(String(error));
    }
  }

  async function handleRescanFolder(node: StorageNode) {
    if (!selectedDrive || busy || node.id >= SYNTHETIC_START) return;
    setRescanning(true);
    setViewError("");
    setNotice("Rescanning folder…");
    try {
      const updated = await rescanFolder(selectedDrive, node.id);
      if (subtree && node.id !== subtree.rootId) {
        await loadSubtree(selectedDrive, subtree.rootId);
      } else {
        setSubtree(updated);
      }
      await refreshBloatSummary(selectedDrive);
      setNotice(`Rescanned ${node.name}.`);
    } catch (error) {
      setViewError(String(error));
      setNotice("");
    } finally {
      setRescanning(false);
    }
  }

  function handleJumpToHit(hit: StorageSearchHit) {
    if (!selectedDrive || busy) return;
    const targetId = hit.node.isDir ? hit.node.id : (hit.node.parentId ?? breadcrumb[0]?.id ?? 0);
    setQuery("");
    setNotice(`Jumped to ${hit.node.name}`);
    void loadSubtree(selectedDrive, targetId, { groupBy: "folders" }).then(() => {
      if (!hit.node.isDir) {
        const latest = useStorageStore.getState().subtree;
        const found = latest?.nodes.find((n) => n.id === hit.node.id);
        if (found) selectNode(found);
      }
    });
  }

  function requestRecycleNodes(targetNodes: StorageNode[]) {
    if (!selectedDrive || !subtree) return;
    const items: DeleteItemSummary[] = [];
    const nodeIds: number[] = [];
    for (const n of targetNodes) {
      const p = getPath(n);
      if (p && canRecycleNode(n, p, selectedDrive)) {
        nodeIds.push(n.id);
        items.push({ path: p, sizeBytes: n.sizeBytes });
      }
    }
    if (!nodeIds.length) return;
    setRecycleError("");
    setRecycleJob({ drive: selectedDrive, nodeIds, items, view: subtree });
  }

  async function confirmRecycle() {
    if (recyclingRef.current || !recycleJob) return;
    recyclingRef.current = true;
    setRecyclePending(true);
    setRecycleError("");
    try {
      const parentView = recycleJob.nodeIds.length === 1
        ? await moveToRecycleBin(recycleJob.drive, recycleJob.nodeIds[0])
        : await moveManyToRecycleBin(recycleJob.drive, recycleJob.nodeIds);

      const keepRoot = root && !isSmallFilesGroup(root.name) && root.id !== parentView.rootId;
      if (keepRoot) {
        await loadSubtree(recycleJob.drive, root.id);
      } else {
        setSubtree(parentView);
      }
      await refreshBloatSummary(recycleJob.drive);
      setRecycleJob(null);
      setContentsId(null);
      clearSelection();
      const count = recycleJob.nodeIds.length;
      setNotice(
        useMock
          ? `Moved ${count === 1 ? "item" : `${count} items`} to simulated Recycle Bin.`
          : `Moved ${count === 1 ? "item" : `${count} items`} to Windows Recycle Bin.`,
      );
    } catch (error) {
      setRecycleError(String(error));
    } finally {
      recyclingRef.current = false;
      setRecyclePending(false);
    }
  }

  function handleSelectBloatVisible() {
    if (!root || !selectedDrive) return;
    if (groupBy !== "folders") {
      setGroupBy("folders");
      setNotice("Switched to Folders view — click \"Select visible for cleanup\" to pick items.");
      return;
    }
    const candidates: StorageNode[] = [];
    for (const id of root.childrenIds) {
      const child = nodes.get(id);
      if (!child || excludedIds.includes(id)) continue;
      const p = getPath(child);
      if (p && canRecycleNode(child, p, selectedDrive)) {
        candidates.push(child);
      } else if (child.isDir) {
        for (const grandId of child.childrenIds) {
          const grand = nodes.get(grandId);
          if (!grand) continue;
          const gp = getPath(grand);
          if (gp && canRecycleNode(grand, gp, selectedDrive)) candidates.push(grand);
        }
      }
      if (candidates.length >= 30) break;
    }
    if (candidates.length > 0) {
      setSelectedIds(candidates.map((c) => c.id), candidates[0]);
      setNotice(`Selected ${candidates.length} reclaimable ${candidates.length === 1 ? "item" : "items"} for review.`);
    } else {
      setNotice("No directly recyclable items are visible here. Drill into a non-system folder or return to the drive root.");
    }
  }

  const current = selectedNode ?? root;
  const contents = (contentsId === null ? undefined : nodes.get(contentsId)) ?? current;
  const currentPath = current ? getPath(current) : null;
  const currentRecyclable = Boolean(current && selectedDrive && canRecycleNode(current, currentPath, selectedDrive));

  const inspectorChildren = useMemo(() => {
    if (!contents) return [];
    if (isSmallFilesGroup(contents.name) && smallGroupItems?.id === contents.id) {
      return smallGroupItems.items;
    }
    return childrenOf(contents, nodes);
  }, [contents, nodes, smallGroupItems]);

  const multiItems = useMemo(() => {
    if (selectedIds.length <= 1 || !selectedDrive) return [];
    return selectedIds
      .map((id) => nodes.get(id))
      .filter((n): n is StorageNode => Boolean(n))
      .map((n) => {
        const p = getPath(n);
        return { node: n, path: p, recyclable: canRecycleNode(n, p, selectedDrive) };
      });
  }, [selectedIds, nodes, selectedDrive, getPath]);

  const compactStrip = driveStripExpanded === null
    ? Boolean(subtree || scanStatus === "complete")
    : !driveStripExpanded;

  const normalizedQuery = query.trim().toLowerCase();
  const activeFilterCount =
    (categoryFilter !== null ? 1 : 0)
    + (groupBy !== "folders" ? 1 : 0)
    + (filterPreset !== "all" ? 1 : 0)
    + (normalizedQuery.length > 0 ? 1 : 0)
    + (excludedIds.length > 0 ? 1 : 0)
    + (customLayoutTarget !== null ? 1 : 0);

  return (
    <div className="storage-workspace span-12">
      <DriveStrip
        drives={drives}
        selectedDrive={selectedDrive}
        scannedDrives={scannedDrives}
        cachedDrives={cachedDrives}
        activeScanDrive={activeScanDrive}
        scanStatus={scanStatus}
        scanProgress={scanProgress}
        scannedBytes={breadcrumb[0]?.sizeBytes}
        compact={compactStrip}
        busy={busy}
        onToggleCompact={() => setDriveStripExpanded(compactStrip)}
        onSelect={(drive) => {
          setQuery("");
          setContentsId(null);
          setNotice("");
          setContextMenu(null);
          selectDrive(drive);
        }}
        onScan={(forceFull) => {
          if (selectedDrive) startDriveScan(selectedDrive, forceFull);
        }}
        onCancel={() => void stopDriveScan()}
      />

      {(scanError || viewError) && (
        <div role="alert" className="shrink-0 rounded-md bg-[rgba(228,99,116,0.12)] px-3 py-1.5 text-xs text-[var(--rose)]">
          {scanError || viewError}
        </div>
      )}

      {root && subtree && current && contents ? (
        <div ref={stageRef} className="storage-stage">
          <section aria-label="Storage explorer stage" aria-busy={loadingSubtree} className="storage-main-pane">
            <BreadcrumbBar
              trail={breadcrumb}
              categoryBytes={subtree.categoryTotals}
              totalBytes={root.sizeBytes}
              category={categoryFilter}
              groupBy={groupBy}
              depthMode={depthMode}
              viewMode={viewMode}
              inspectorCollapsed={inspectorCollapsed}
              filtersExpanded={filtersExpanded}
              activeFilterCount={activeFilterCount}
              excludedCount={excludedIds.length}
              hasCustomLayout={customLayoutTarget !== null}
              query={query}
              searchHits={searchHits}
              searchTruncated={searchTruncated}
              searching={searching}
              disabled={busy}
              onNavigate={openFolder}
              onUp={goUp}
              onCategory={setCategoryFilter}
              onGroupBy={setGroupBy}
              onDepthMode={setDepthMode}
              onViewMode={setViewMode}
              onToggleInspector={toggleInspectorCollapsed}
              onToggleFilters={toggleFiltersExpanded}
              onClearExcluded={clearExcluded}
              onResetLayout={resetCustomLayout}
              onQuery={setQuery}
              onJumpToHit={handleJumpToHit}
            />

            {filtersExpanded && (
              <BloatRadarStrip
                summary={bloatSummary}
                activePreset={filterPreset}
                disabled={busy}
                onSelectPreset={(preset) => {
                  setFilterPreset(preset);
                  setNotice("");
                }}
                onSelectTopItems={handleSelectBloatVisible}
              />
            )}

            <div
              ref={mainContentRef}
              className={`flex min-h-0 flex-1 gap-2 p-2.5 ${
                viewMode === "split" && mainPaneWidth >= 920 ? "flex-row" : "flex-col"
              }`}
            >
              {root.childrenIds.length === 0 || root.childrenIds.every((id) => excludedIds.includes(id)) ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-lg bg-[var(--bg-inset)] p-6 text-center text-sm text-muted">
                  <p>
                    {root.childrenIds.length > 0
                      ? "All items in this view are temporarily hidden."
                      : filterPreset !== "all"
                        ? `No ${bloatPresetLabels[filterPreset]} items found inside ${root.name}.`
                        : "This folder is empty."}
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    {root.childrenIds.length > 0 && excludedIds.length > 0 && (
                      <button
                        type="button"
                        onClick={clearExcluded}
                        className="storage-hover-zoom h-8 cursor-pointer rounded-md bg-[rgba(232,168,76,0.16)] px-3 text-xs font-medium text-[var(--amber)] hover:bg-[rgba(232,168,76,0.24)]"
                      >
                        Restore hidden items
                      </button>
                    )}
                    {filterPreset !== "all" && breadcrumb.length > 1 && selectedDrive && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => openFolder(breadcrumb[0].id)}
                        className="storage-hover-zoom h-8 cursor-pointer rounded-md bg-[rgba(108,184,216,0.16)] px-3 text-xs font-medium text-[var(--text-primary)] hover:bg-[rgba(108,184,216,0.24)]"
                      >
                        Show all {bloatPresetLabels[filterPreset]} on {selectedDrive}
                      </button>
                    )}
                    {filterPreset !== "all" && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setFilterPreset("all")}
                        className="h-8 cursor-pointer rounded-md bg-[var(--bg-card)] px-3 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-card-hover)] hover:text-[var(--text-primary)]"
                      >
                        Clear filter
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  {(viewMode === "treemap" || viewMode === "split") && (
                    <div className={`flex min-h-0 min-w-0 flex-col ${viewMode === "split" ? "flex-[3]" : "flex-1"}`}>
                      <CanvasTreemap
                        root={root}
                        nodes={nodes}
                        selectedIds={selectedIds}
                        hoveredNodeId={hoveredNodeId}
                        excludedIds={excludedIds}
                        category={categoryFilter}
                        query={normalizedQuery}
                        searchMatchIds={searchMatchIds}
                        depthMode={depthMode}
                        driveBytes={subtree.totalDriveBytes}
                        compact={viewMode === "split"}
                        customLayoutTarget={customLayoutTarget}
                        onCustomLayoutChange={setCustomLayoutTarget}
                        getPath={getPath}
                        onSelect={(node) => {
                          selectNode(node);
                          setContentsId(null);
                          setNotice("");
                        }}
                        onToggleSelect={(node) => {
                          toggleSelectNode(node);
                          setNotice("");
                        }}
                        onHover={setHoveredNodeId}
                        onOpen={openFolder}
                        onUp={goUp}
                        onContextMenu={(node, clientX, clientY) => {
                          if (!selectedIds.includes(node.id)) selectNode(node);
                          setContextMenu({ node, x: clientX, y: clientY });
                        }}
                      />
                    </div>
                  )}

                  {(viewMode === "list" || viewMode === "split") && (
                    <div className={`flex min-h-0 min-w-0 flex-col ${viewMode === "split" ? "flex-[2]" : "flex-1"}`}>
                      <RankedListView
                        root={root}
                        nodes={nodes}
                        selectedIds={selectedIds}
                        hoveredNodeId={hoveredNodeId}
                        excludedIds={excludedIds}
                        category={categoryFilter}
                        query={normalizedQuery}
                        searchMatchIds={searchMatchIds}
                        compact={viewMode === "split"}
                        onSelect={(node) => {
                          selectNode(node);
                          setContentsId(null);
                          setNotice("");
                        }}
                        onToggleSelect={(node) => {
                          toggleSelectNode(node);
                          setNotice("");
                        }}
                        onHover={setHoveredNodeId}
                        onOpen={openFolder}
                        onContextMenu={(node, clientX, clientY) => {
                          if (!selectedIds.includes(node.id)) selectNode(node);
                          setContextMenu({ node, x: clientX, y: clientY });
                        }}
                      />
                    </div>
                  )}
                </>
              )}
            </div>
          </section>

          {!inspectorCollapsed && (
            <>
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize storage inspector"
                data-dragging={draggingSplit}
                onPointerDown={startSplitterDrag}
                className="storage-splitter"
              />
              <div className="storage-inspector-pane" style={{ width: inspectorWidth }}>
                <StorageInspector
                  node={current}
                  folderBytes={root.sizeBytes}
                  driveBytes={subtree.totalDriveBytes}
                  path={currentPath}
                  contents={contents}
                  children={inspectorChildren}
                  smallGroupLoading={smallGroupLoading && isSmallFilesGroup(contents.name)}
                  selectedId={selectedNode?.id}
                  hoveredNodeId={hoveredNodeId}
                  multiItems={multiItems}
                  canOpen={current.isDir && current.id !== root.id}
                  canRescan={current.isDir && current.id < SYNTHETIC_START && groupBy === "folders"}
                  canExclude={current.id !== root.id}
                  canRecycle={currentRecyclable}
                  busy={busy}
                  message={notice}
                  onSelect={(node) => {
                    setContentsId(contents.id);
                    selectNode(node);
                    setNotice("");
                  }}
                  onHover={setHoveredNodeId}
                  onOpen={openFolder}
                  onRescan={(node) => void handleRescanFolder(node)}
                  onCopy={(value) => void runAction(() => navigator.clipboard.writeText(value), "Path copied.")}
                  onReveal={(value) => void runAction(
                    () => revealInExplorer(value),
                    useMock ? "Explorer reveal simulated." : "Location revealed in Explorer.",
                  )}
                  onExclude={(node) => {
                    excludeNode(node.id);
                    setNotice(`Temporarily hid "${node.name}" from view.`);
                  }}
                  onRecycleSingle={() => requestRecycleNodes([current])}
                  onRemoveFromSelection={(id) => {
                    const next = selectedIds.filter((sid) => sid !== id);
                    setSelectedIds(next);
                  }}
                  onClearSelection={clearSelection}
                  onRecycleMany={() => requestRecycleNodes(multiItems.map((m) => m.node))}
                />
              </div>
            </>
          )}
        </div>
      ) : (
        <section
          aria-label="Storage map"
          className="grid flex-1 place-items-center rounded-[var(--radius-card)] bg-[var(--bg-card)] p-6 text-sm text-muted shadow-[0_6px_20px_rgba(0,0,0,0.24)]"
        >
          {loadingSubtree
            ? "Opening drive…"
            : scanStatus === "scanning"
              ? "Building the storage map… You can switch tabs and this scan will finish in the background."
              : "Select a drive and click Scan drive to explore your storage."}
        </section>
      )}

      {contextMenu && subtree && selectedDrive && (
        <ContextMenu
          menu={contextMenu}
          path={getPath(contextMenu.node)}
          canDrill={contextMenu.node.isDir && contextMenu.node.id !== root?.id}
          canRescan={contextMenu.node.isDir && contextMenu.node.id < SYNTHETIC_START && groupBy === "folders"}
          canExclude={contextMenu.node.id !== root?.id}
          canRecycle={canRecycleNode(contextMenu.node, getPath(contextMenu.node), selectedDrive)}
          hasCustomLayout={customLayoutTarget !== null}
          onClose={() => setContextMenu(null)}
          onDrill={(node) => openFolder(node.id)}
          onRescan={(node) => void handleRescanFolder(node)}
          onReveal={(value) => void runAction(
            () => revealInExplorer(value),
            useMock ? "Explorer reveal simulated." : "Location revealed in Explorer.",
          )}
          onCopyPath={(value) => void runAction(() => navigator.clipboard.writeText(value), "Path copied.")}
          onExclude={(node) => {
            excludeNode(node.id);
            setNotice(`Temporarily hid "${node.name}" from view.`);
          }}
          onRecycle={(node) => requestRecycleNodes([node])}
          onResetLayout={resetCustomLayout}
        />
      )}

      {recycleJob && (
        <DeleteConfirmModal
          items={recycleJob.items}
          simulated={useMock}
          pending={recyclePending}
          error={recycleError}
          onCancel={() => setRecycleJob(null)}
          onConfirm={() => void confirmRecycle()}
        />
      )}
    </div>
  );
}
