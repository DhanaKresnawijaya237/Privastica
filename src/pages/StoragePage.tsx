import { HardDrive, ScanLine, Square } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BreadcrumbBar } from "../components/treemap/BreadcrumbBar";
import { CanvasTreemap } from "../components/treemap/CanvasTreemap";
import { DeleteConfirmModal } from "../components/treemap/DeleteConfirmModal";
import { StorageInspector } from "../components/treemap/StorageInspector";
import { formatBytes, formatCount, isSmallFilesGroup } from "../components/treemap/colors";
import type { FileCategory, StorageNode, StorageSubtreeResponse } from "../contracts/storage";
import type { DriveInfo } from "../contracts/system";
import { cancelScan, getStorageSubtree, moveToRecycleBin, revealInExplorer, scanDrive, useMock } from "../services/ipc";
import { useStorageStore } from "../stores/storageStore";
import { useDiskTelemetry, useStaticSystemInfo } from "../stores/telemetryStore";
import { useUiStore } from "../stores/uiStore";

const noDrives: DriveInfo[] = [];
const healthColors = { Healthy: "emerald", Warning: "amber", Critical: "rose", Unknown: "sky" };
const protectedTrees = new Set(["windows", "recovery", "boot", "system volume information", "$recycle.bin", "efi"]);
const protectedRoots = new Set(["program files", "program files (x86)", "programdata", "users",
  "pagefile.sys", "hiberfil.sys", "swapfile.sys", "bootmgr", "bootnxt"]);

function childrenOf(node: StorageNode, nodes: ReadonlyMap<number, StorageNode>) {
  return node.childrenIds.flatMap((id) => {
    const child = nodes.get(id);
    return child ? [child] : [];
  });
}

function buildPath(node: StorageNode, subtree: StorageSubtreeResponse, nodes: ReadonlyMap<number, StorageNode>, drive: string) {
  if (isSmallFilesGroup(node.name)) return null;
  const suffix: string[] = [];
  let current = node;
  while (current.id !== subtree.rootId) {
    suffix.unshift(current.name);
    const parent = current.parentId === null ? undefined : nodes.get(current.parentId);
    if (!parent || suffix.length > 2) return null;
    current = parent;
  }
  const segments = [...subtree.breadcrumb.slice(1).map(({ name }) => name), ...suffix]
    .filter((name) => !isSmallFilesGroup(name));
  if (segments.some((name) => !name || /[\\/:*?"<>|\x00-\x1f]/.test(name) || name === "." || name === "..")) return null;
  return `${drive.replace(/\\+$/, "")}\\${segments.join("\\")}`;
}

function canRecycle(node: StorageNode, path: string | null, drive: string) {
  if (!path || node.parentId === null || node.category === "system") return false;
  const relative = path.slice(drive.replace(/\\+$/, "").length + 1);
  const [first, ...remaining] = relative.toLowerCase().split("\\").map((part) => part.replace(/[. ]+$/, ""));
  return Boolean(first) && !protectedTrees.has(first) && (remaining.length > 0 || !protectedRoots.has(first));
}

interface RecycleTarget {
  drive: string;
  node: StorageNode;
  path: string;
  sizeBytes: number;
  view: StorageSubtreeResponse;
}

function DriveStrip({ drives, selectedDrive, scannedBytes, onSelect }: {
  drives: DriveInfo[];
  selectedDrive: string | null;
  scannedBytes?: number;
  onSelect: (drive: string) => void;
}) {
  const disks = useDiskTelemetry();

  return (
    <div className="flex gap-3 overflow-x-auto p-0.5" role="group" aria-label="Select drive">
      {drives.map((drive) => {
        const disk = disks.find(({ id, mountPoints }) => id === drive.id && mountPoints.includes(drive.mountPoint))
          ?? disks.find(({ mountPoints }) => mountPoints.includes(drive.mountPoint))
          ?? disks.find(({ id }) => id === drive.id);
        const selected = drive.mountPoint === selectedDrive;
        const used = selected && useMock && scannedBytes !== undefined ? scannedBytes : drive.totalBytes - drive.freeBytes;
        const free = drive.totalBytes - used;
        const percent = drive.totalBytes > 0 ? Math.min(100, Math.max(0, used / drive.totalBytes * 100)) : 0;
        return (
          <button key={drive.mountPoint} type="button" aria-pressed={selected} onClick={() => onSelect(drive.mountPoint)}
            className="w-[min(100%,360px)] shrink-0 cursor-pointer rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-panel p-3.5 text-left hover:bg-surface aria-pressed:border-[var(--sky)]">
            <span className="mb-3 flex items-start gap-2.5">
              <span className="grid size-9 shrink-0 place-items-center rounded-md border border-[var(--border-hairline)] bg-[var(--bg-inset)] text-[var(--sky)]">
                <HardDrive size={18} aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <span className="num text-base font-medium">{drive.mountPoint}</span>
                  <span className="status-tag text-muted">{drive.fileSystem}</span>
                </span>
                <span className="block truncate text-xs text-muted">{drive.model}</span>
              </span>
              <span className={`status-tag status-${healthColors[drive.smartStatus]}`}
                title={drive.smartHealthPct === null ? undefined : `SMART health ${drive.smartHealthPct}%`}>{drive.smartStatus}</span>
            </span>
            <span className="bar-track block" aria-hidden="true"><span className="bar-fill bar-sky block" style={{ width: `${percent}%` }} /></span>
            <span className="mt-1.5 flex flex-wrap justify-between gap-x-2 text-[11px] text-muted">
              <span className="num">{formatBytes(used)} / {formatBytes(drive.totalBytes)} used</span>
              <span className="num text-[var(--emerald)]">{formatBytes(free)} free</span>
            </span>
            <span className="mt-2.5 grid grid-cols-3 gap-1.5 border-t border-[var(--border-hairline)] pt-2.5">
              <span className="text-[11px] text-muted">Read<span className="num block text-xs text-[var(--text-secondary)]">{disk ? `${(disk.readBytesPerSec / 1_000_000).toFixed(1)} MB/s` : "—"}</span></span>
              <span className="text-[11px] text-muted">Write<span className="num block text-xs text-[var(--text-secondary)]">{disk ? `${(disk.writeBytesPerSec / 1_000_000).toFixed(1)} MB/s` : "—"}</span></span>
              <span className="text-[11px] text-muted">Temperature<span className="num block text-xs text-[var(--text-secondary)]">{disk?.tempC == null ? "—" : `${disk.tempC.toFixed(1)} °C`}</span></span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

export default function StoragePage() {
  const drives = useStaticSystemInfo()?.drives ?? noDrives;
  const { selectedDrive, scanStatus, scanProgress, scanResult, scanError, subtree, breadcrumb, selectedNode,
    categoryFilter, selectDrive, beginScan, applyScanEvent, resetScan, setSubtree, selectNode, setCategoryFilter } = useStorageStore();
  const [query, setQuery] = useState("");
  const [contentsId, setContentsId] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [viewError, setViewError] = useState("");
  const [notice, setNotice] = useState("");
  const [target, setTarget] = useState<RecycleTarget | null>(null);
  const [recyclePending, setRecyclePending] = useState(false);
  const [recycleError, setRecycleError] = useState("");
  const session = useRef<object | null>(null);
  const viewRequest = useRef(0);
  const activeScan = useRef<{ drive: string } | null>(null);
  const recycling = useRef(false);

  useEffect(() => {
    session.current = {};
    return () => {
      session.current = null;
      viewRequest.current++;
      const scan = activeScan.current;
      if (scan) {
        activeScan.current = null;
        resetScan();
        void cancelScan(scan.drive).catch(() => {});
      }
    };
  }, [resetScan]);

  useEffect(() => {
    if (!selectedDrive && drives[0]) selectDrive(drives[0].mountPoint);
  }, [drives, selectDrive, selectedDrive]);

  const nodes = useMemo(() => new Map(subtree?.nodes.map((node) => [node.id, node])), [subtree]);
  const root = subtree ? nodes.get(subtree.rootId) : undefined;
  const getPath = useCallback((node: StorageNode) => subtree && selectedDrive
    ? buildPath(node, subtree, nodes, selectedDrive) : null, [subtree, selectedDrive, nodes]);
  const categoryBytes = useMemo(() => {
    const totals: Partial<Record<FileCategory, number>> = {};
    if (!root) return totals;
    for (const child of childrenOf(root, nodes)) {
      const leaves = isSmallFilesGroup(child.name) ? [] : childrenOf(child, nodes);
      let counted = 0;
      for (const leaf of leaves) {
        totals[leaf.category] = (totals[leaf.category] ?? 0) + leaf.sizeBytes;
        counted += leaf.sizeBytes;
      }
      totals[child.category] = (totals[child.category] ?? 0) + Math.max(0, child.sizeBytes - counted);
    }
    return totals;
  }, [root, nodes]);

  const busy = loading || cancelling || scanStatus === "scanning" || recyclePending;
  const normalizedQuery = query.trim().toLowerCase();
  const hasMatch = !normalizedQuery || subtree?.nodes.some((node) => node.id !== subtree.rootId && node.name.toLowerCase().includes(normalizedQuery));

  const loadFolder = useCallback(async (drive: string, id: number) => {
    const request = ++viewRequest.current;
    const current = () => request === viewRequest.current && useStorageStore.getState().selectedDrive === drive
      && useUiStore.getState().lastActiveRoute === "storage";
    setViewError("");
    setLoading(true);
    try {
      const view = await getStorageSubtree(drive, id);
      if (current()) {
        setSubtree(view);
        setQuery("");
        setContentsId(null);
        setNotice("");
      }
    } catch (error) {
      if (current()) setViewError(String(error));
    } finally {
      if (current()) setLoading(false);
    }
  }, [setSubtree]);

  async function stopScan() {
    const scan = activeScan.current;
    if (!scan) return;
    activeScan.current = null;
    const startedIn = session.current;
    setCancelling(true);
    resetScan();
    try {
      await cancelScan(scan.drive);
    } catch (error) {
      if (session.current === startedIn && useStorageStore.getState().selectedDrive === scan.drive) setViewError(String(error));
    } finally {
      if (session.current === startedIn) setCancelling(false);
    }
  }

  function chooseDrive(drive: string) {
    if (useStorageStore.getState().selectedDrive === drive) return;
    void stopScan();
    viewRequest.current++;
    selectDrive(drive);
    setLoading(false);
    setQuery("");
    setContentsId(null);
    setViewError("");
    setNotice("");
  }

  function startScan() {
    if (!selectedDrive || activeScan.current || busy) return;
    const scan = { drive: selectedDrive };
    const current = () => activeScan.current === scan && useStorageStore.getState().selectedDrive === scan.drive
      && useUiStore.getState().lastActiveRoute === "storage";
    activeScan.current = scan;
    viewRequest.current++;
    setViewError("");
    beginScan();
    void scanDrive(scan.drive, (event) => {
      if (!current()) return;
      applyScanEvent(event);
      if (event.type !== "progress") activeScan.current = null;
      if (event.type === "complete") void loadFolder(scan.drive, event.rootId);
    }).catch((error: unknown) => {
      if (!current()) return;
      activeScan.current = null;
      applyScanEvent({ type: "error", message: String(error) });
    });
  }

  const openFolder = useCallback((id: number) => {
    if (!busy && !target && selectedDrive && id !== subtree?.rootId) void loadFolder(selectedDrive, id);
  }, [busy, loadFolder, target, selectedDrive, subtree?.rootId]);

  const up = useCallback(() => {
    const parent = breadcrumb[breadcrumb.length - 2];
    if (parent) openFolder(parent.id);
  }, [breadcrumb, openFolder]);

  useEffect(() => {
    if (breadcrumb.length < 2 || target || busy) return;
    function handleBack(event: KeyboardEvent) {
      if (event.defaultPrevented || event.key !== "Backspace" || event.isComposing || event.repeat
        || event.altKey || event.ctrlKey || event.metaKey || useUiStore.getState().searchOpen) return;
      if (event.target instanceof HTMLElement && (event.target.isContentEditable
        || event.target.closest("input, textarea, select, [role='textbox']"))) return;
      event.preventDefault();
      up();
    }
    window.addEventListener("keydown", handleBack);
    return () => window.removeEventListener("keydown", handleBack);
  }, [breadcrumb.length, busy, target, up]);

  async function showAction(action: () => Promise<void>, success: string) {
    const startedIn = session.current;
    const initial = useStorageStore.getState();
    function report(text: string) {
      const latest = useStorageStore.getState();
      if (session.current === startedIn && initial.subtree === latest.subtree && initial.selectedNode === latest.selectedNode) setNotice(text);
    }
    try {
      await action();
      report(success);
    } catch (error) {
      report(String(error));
    }
  }

  async function recycle() {
    if (recycling.current || !target || !canRecycle(target.node, target.path, target.drive)) return;
    const initial = useStorageStore.getState();
    if (initial.subtree !== target.view || initial.selectedDrive !== target.drive) return;
    const startedIn = session.current;
    recycling.current = true;
    setRecyclePending(true);
    setRecycleError("");
    try {
      const parent = await moveToRecycleBin(target.drive, target.node.id);
      const view = root && !isSmallFilesGroup(root.name) && root.id !== parent.rootId
        ? await getStorageSubtree(target.drive, root.id).catch(() => parent) : parent;
      const latest = useStorageStore.getState();
      if (latest.selectedDrive === target.drive && latest.subtree === target.view) setSubtree(view);
      if (startedIn === session.current) {
        setTarget(null);
        setContentsId(null);
        setNotice(useMock ? "Moved to the simulated Recycle Bin." : "Moved to the Windows Recycle Bin.");
      }
    } catch (error) {
      if (startedIn === session.current) setRecycleError(String(error));
    } finally {
      recycling.current = false;
      if (startedIn === session.current) setRecyclePending(false);
    }
  }

  const current = selectedNode ?? root;
  const contents = (contentsId === null ? undefined : nodes.get(contentsId)) ?? current;
  const path = current ? getPath(current) : null;
  const recyclable = Boolean(current && selectedDrive && canRecycle(current, path, selectedDrive));
  const method = scanResult?.method ?? scanProgress?.method;

  return (
    <div className="span-12 min-w-0 space-y-4">
      <section aria-labelledby="storage-drives" className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="storage-drives" className="text-base font-semibold">Drives</h2>
          <button type="button" disabled={scanStatus !== "scanning" && (!selectedDrive || busy)}
            onClick={() => { if (scanStatus === "scanning") void stopScan(); else startScan(); }}
            className="flex min-h-9 cursor-pointer items-center gap-2 rounded-md border border-[var(--sky)] bg-[var(--sky-fill)] px-3 text-[13px] font-medium text-[var(--text-primary)] hover:bg-surface disabled:cursor-default disabled:opacity-50">
            {scanStatus === "scanning" ? <Square size={13} aria-hidden="true" /> : <ScanLine size={15} aria-hidden="true" />}
            {scanStatus === "scanning" ? "Cancel" : cancelling ? "Cancelling…" : subtree ? "Rescan drive" : "Scan drive"}
          </button>
        </div>
        {drives.length ? <DriveStrip drives={drives} selectedDrive={selectedDrive} scannedBytes={breadcrumb[0]?.sizeBytes} onSelect={chooseDrive} />
          : <p className="text-sm text-muted">Drive information is unavailable.</p>}
        {(scanStatus === "scanning" || scanResult) && (
          <div className="space-y-1 rounded-md border border-[var(--border-hairline)] bg-panel px-3 py-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted" role="status">
              <span className="text-[var(--text-secondary)]">{scanStatus === "scanning" ? "Scanning" : "Scan complete"}</span>
              {method && <span className="status-tag status-sky">{method === "mft" ? "MFT Instant" : "Standard Walk"}</span>}
              {scanStatus === "scanning" && scanProgress && (
                <span className="num">{formatCount.format(scanProgress.scannedFiles)} files · {formatBytes(scanProgress.scannedBytes)}</span>
              )}
              {scanResult && <span className="num">{formatBytes(scanResult.totalBytes)} · {(scanResult.durationMs / 1000).toFixed(1)} s</span>}
            </div>
            {scanStatus === "scanning" && (
              <progress className="block h-1.5 w-full accent-[var(--sky)]" aria-label="Drive scan progress" />
            )}
          </div>
        )}
        {scanError && <p role="alert" className="text-sm text-[var(--rose)]">{scanError}</p>}
        {viewError && <p role="alert" className="text-sm text-[var(--rose)]">{viewError}</p>}
      </section>

      {root && subtree && current && contents ? (
        <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(250px,290px)]">
          <section aria-label="Storage map" aria-busy={loading}
            className="min-w-0 rounded-[var(--radius-card)] border border-[var(--border-hairline)] border-t-[var(--border-top-edge)] bg-panel">
            <BreadcrumbBar trail={breadcrumb} categoryBytes={categoryBytes} totalBytes={root.sizeBytes} category={categoryFilter}
              query={query} disabled={busy} onNavigate={openFolder} onUp={up} onCategory={setCategoryFilter} onQuery={setQuery} />
            <div className="p-3">
              {root.childrenIds.length ? <CanvasTreemap root={root} nodes={nodes} selectedId={selectedNode?.id} category={categoryFilter}
                query={normalizedQuery} driveBytes={subtree.totalDriveBytes} getPath={getPath}
                onSelect={(node) => { selectNode(node); setContentsId(null); setNotice(""); }} onOpen={openFolder} onUp={up} />
                : <div className="grid min-h-64 place-items-center rounded-md bg-[var(--bg-inset)] p-4 text-sm text-muted">This folder is empty.</div>}
              {!hasMatch && <p className="mt-2 text-xs text-muted" role="status">No matching names in this view.</p>}
              {loading && <p className="mt-2 text-xs text-muted" role="status">Opening folder…</p>}
            </div>
          </section>
          <StorageInspector node={current} path={path} contents={contents} children={childrenOf(contents, nodes)}
            driveBytes={subtree.totalDriveBytes} selectedId={selectedNode?.id} canOpen={current.isDir && current.id !== root.id}
            canRecycle={recyclable} busy={busy} message={notice} onOpen={openFolder}
            onSelect={(node) => { setContentsId(contents.id); selectNode(node); setNotice(""); }}
            onCopy={(value) => void showAction(() => navigator.clipboard.writeText(value), "Path copied.")}
            onReveal={(value) => void showAction(() => revealInExplorer(value), useMock ? "Explorer reveal simulated." : "Location revealed in Explorer.")}
            onRecycle={() => {
              if (recyclable && path && selectedDrive) {
                setRecycleError("");
                setTarget({ drive: selectedDrive, node: current, path, sizeBytes: current.sizeBytes, view: subtree });
              }
            }} />
        </div>
      ) : (
        <section aria-label="Storage map" className="grid min-h-64 place-items-center rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-panel p-5 text-sm text-muted">
          {loading ? "Opening drive…" : scanStatus === "scanning" ? "Building the storage map…" : "Scan a drive to see how its space is used."}
        </section>
      )}
      {target && <DeleteConfirmModal path={target.path} sizeBytes={target.sizeBytes} simulated={useMock} pending={recyclePending} error={recycleError}
        onCancel={() => setTarget(null)} onConfirm={() => void recycle()} />}
    </div>
  );
}
