import {
  CheckSquare,
  Copy,
  EyeOff,
  File,
  Folder,
  FolderOpen,
  HardDrive,
  Layers,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import type { StorageNode } from "../../contracts/storage";
import { categories, formatAge, formatBytes, formatCount, formatShare, isSmallFilesGroup } from "./colors";

interface MultiItem {
  node: StorageNode;
  path: string | null;
  recyclable: boolean;
}

interface Props {
  node: StorageNode;
  folderBytes: number;
  driveBytes: number;
  path: string | null;
  contents: StorageNode;
  children: StorageNode[];
  smallGroupLoading?: boolean;
  selectedId?: number;
  hoveredNodeId: number | null;
  multiItems: MultiItem[];
  canOpen: boolean;
  canRescan: boolean;
  canExclude: boolean;
  canRecycle: boolean;
  busy: boolean;
  message: string;
  onSelect: (node: StorageNode) => void;
  onHover: (id: number | null) => void;
  onOpen: (id: number) => void;
  onRescan: (node: StorageNode) => void;
  onCopy: (path: string) => void;
  onReveal: (path: string) => void;
  onExclude: (node: StorageNode) => void;
  onRecycleSingle: () => void;
  onRemoveFromSelection: (id: number) => void;
  onClearSelection: () => void;
  onRecycleMany: () => void;
}

const actionClass =
  "flex min-h-8 cursor-pointer items-center gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-inset)] px-2.5 text-left text-xs text-[var(--text-secondary)] enabled:hover:border-[var(--border-hover)] enabled:hover:bg-surface disabled:cursor-default disabled:opacity-40";

export function StorageInspector({
  node,
  folderBytes,
  driveBytes,
  path,
  contents,
  children,
  smallGroupLoading = false,
  selectedId,
  hoveredNodeId,
  multiItems,
  canOpen,
  canRescan,
  canExclude,
  canRecycle,
  busy,
  message,
  onSelect,
  onHover,
  onOpen,
  onRescan,
  onCopy,
  onReveal,
  onExclude,
  onRecycleSingle,
  onRemoveFromSelection,
  onClearSelection,
  onRecycleMany,
}: Props) {
  // Multi-Select Mode when > 1 item selected
  if (multiItems.length > 1) {
    const totalBytes = multiItems.reduce((sum, item) => sum + item.node.sizeBytes, 0);
    const recyclableItems = multiItems.filter((item) => item.recyclable);
    const protectedCount = multiItems.length - recyclableItems.length;

    return (
      <aside aria-label="Multi-select storage inspector" className="flex h-full min-h-0 flex-col p-3.5">
        <div className="flex items-center justify-between gap-2 pb-3">
          <div className="flex items-center gap-2">
            <span className="grid size-8 shrink-0 place-items-center rounded-md border border-[var(--sky)] bg-[var(--sky-fill)] text-[var(--sky)]">
              <CheckSquare size={16} aria-hidden="true" />
            </span>
            <div>
              <p className="text-[11px] text-muted">Multi-Select</p>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                {multiItems.length} items selected
              </h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onClearSelection}
            className="cursor-pointer rounded-md border border-[var(--border-hairline)] px-2 py-1 text-[11px] text-muted hover:border-[var(--border-hover)] hover:text-[var(--text-primary)]"
          >
            Clear
          </button>
        </div>

        <div className="mb-3 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-inset)] p-2.5">
          <div className="text-[11px] text-muted">Combined reclaimable size</div>
          <div className="num text-xl font-medium text-[var(--sky)]">{formatBytes(totalBytes)}</div>
          <div className="num text-[11px] text-muted">
            {formatShare(totalBytes, driveBytes)} of drive
            {protectedCount > 0 && ` · ${protectedCount} protected`}
          </div>
        </div>

        <div className="storage-scroll min-h-0 flex-1 space-y-1 overflow-y-auto pr-0.5">
          {multiItems.map(({ node: item, recyclable }) => {
            const cat = categories[item.category];
            return (
              <div
                key={item.id}
                onMouseEnter={() => onHover(item.id)}
                onMouseLeave={() => onHover(null)}
                className="flex items-center gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-inset)] px-2 py-1.5 text-xs"
              >
                <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: cat.accent }} aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-[var(--text-primary)]" title={item.name}>
                    {item.name}
                  </span>
                  <span className="num text-[10.5px] text-muted">
                    {formatBytes(item.sizeBytes)}
                    {!recyclable && " · Protected"}
                  </span>
                </span>
                <button
                  type="button"
                  aria-label={`Remove ${item.name} from selection`}
                  onClick={() => onRemoveFromSelection(item.id)}
                  className="grid size-5 shrink-0 cursor-pointer place-items-center rounded text-muted hover:bg-surface hover:text-[var(--text-primary)]"
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>

        <div className="mt-3 grid gap-1.5 border-t border-[var(--border-hairline)] pt-3">
          <button
            type="button"
            disabled={busy || recyclableItems.length === 0}
            onClick={onRecycleMany}
            className="flex min-h-9 cursor-pointer items-center justify-center gap-2 rounded-md bg-[#8f3949] px-3 text-xs font-medium text-white hover:bg-[#a64a5a] disabled:cursor-default disabled:opacity-40"
          >
            <Trash2 size={14} aria-hidden="true" />
            Move {recyclableItems.length} {recyclableItems.length === 1 ? "item" : "items"} to Recycle Bin
          </button>
          {message && <p className="text-xs text-muted" role="status">{message}</p>}
        </div>
      </aside>
    );
  }

  // Single-Item Mode
  const group = isSmallFilesGroup(node.name);
  const details = categories[node.category];
  const Icon = group ? Layers : node.parentId === null ? HardDrive : node.isDir ? Folder : File;
  const groupContents = isSmallFilesGroup(contents.name);
  const displayed = groupContents ? children : children.slice(0, 15);
  const largest = children[0]?.sizeBytes || 1;

  const hasContentsSection = contents.isDir || groupContents;

  return (
    <aside aria-label="Storage inspector" className="flex h-full min-h-0 flex-col p-3.5">
      <div className={`storage-scroll flex min-h-0 flex-col ${hasContentsSection ? "flex-1" : "overflow-y-auto"}`}>
        <div className="shrink-0 space-y-2.5">
          <div className="flex items-center gap-2.5">
            <span
              className="grid size-8.5 shrink-0 place-items-center rounded-md border border-[var(--border-hairline)] bg-[var(--bg-inset)]"
              style={{ color: details.accent }}
            >
              <Icon size={16} aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[11px] text-muted">
                {node.parentId === null ? "Drive" : group ? "Grouped small items" : node.isDir ? "Folder" : "File"}
              </p>
              <h2 className="wrap-anywhere text-[14px] leading-tight font-medium text-[var(--text-primary)]">{node.name}</h2>
            </div>
            <span className="status-tag shrink-0 text-[10.5px]" style={{ color: details.accent }}>
              {details.label}
            </span>
          </div>

          {path && (
            <div className="flex items-start gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-inset)] p-2">
              <p className="num min-w-0 flex-1 wrap-anywhere text-[11px] text-[var(--text-secondary)]">{path}</p>
              <button
                type="button"
                aria-label="Copy path"
                title="Copy path"
                onClick={() => onCopy(path)}
                className="shrink-0 cursor-pointer rounded p-0.5 text-muted hover:text-[var(--text-primary)]"
              >
                <Copy size={13} aria-hidden="true" />
              </button>
            </div>
          )}

          <dl className="grid grid-cols-2 gap-x-3 gap-y-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-inset)] p-2.5">
            <div className="col-span-2 min-w-0">
              <dt className="text-[11px] text-muted">Size</dt>
              <dd className="num text-lg font-medium text-[var(--text-primary)]">{formatBytes(node.sizeBytes)}</dd>
              <dd className="num text-[10.5px] text-muted">{formatCount.format(node.sizeBytes)} bytes</dd>
            </div>
            <div>
              <dt className="text-[10.5px] text-muted">Of folder / drive</dt>
              <dd className="num text-xs text-[var(--text-secondary)]">
                {formatShare(node.sizeBytes, folderBytes)} / {formatShare(node.sizeBytes, driveBytes)}
              </dd>
            </div>
            <div>
              <dt className="text-[10.5px] text-muted">Files · Modified</dt>
              <dd className="num text-xs text-[var(--text-secondary)]">
                {formatCount.format(node.fileCount)} · {formatAge(node.modifiedUnix)}
              </dd>
            </div>
          </dl>
        </div>

        {/* Top Contents / Small Items Breakdown */}
        {hasContentsSection && (
          <section
            className="mt-3 flex min-h-[110px] flex-1 flex-col border-t border-[var(--border-hairline)] pt-2.5"
            aria-label={groupContents ? "Small items breakdown" : "Top contents"}
          >
            <div className="mb-1.5 flex shrink-0 items-center justify-between gap-2">
              <h3 className="text-xs font-medium text-[var(--text-secondary)]">
                {groupContents ? "Small items breakdown" : "Top contents"}
              </h3>
              {contents.id !== node.id && (
                <span className="truncate text-[11px] text-muted">{contents.name}</span>
              )}
            </div>

            {smallGroupLoading ? (
              <p className="py-2 text-xs text-muted">Loading breakdown…</p>
            ) : displayed.length > 0 ? (
              <ul className="storage-scroll min-h-0 flex-1 space-y-1 overflow-y-auto pr-0.5">
                {displayed.map((child) => {
                  const isSelected = selectedId === child.id;
                  const isHovered = hoveredNodeId === child.id;
                  return (
                    <li key={child.id}>
                      <button
                        type="button"
                        aria-pressed={isSelected}
                        onMouseEnter={() => onHover(child.id)}
                        onMouseLeave={() => onHover(null)}
                        onClick={() => onSelect(child)}
                        onDoubleClick={() => { if (child.isDir) onOpen(child.id); }}
                        className={`block w-full cursor-pointer rounded-md border px-1.5 py-1 text-left transition-colors ${
                          isSelected
                            ? "border-[var(--sky)] bg-[var(--sky-fill)]"
                            : isHovered
                              ? "border-[var(--border-hover)] bg-surface"
                              : "border-transparent hover:bg-surface"
                        }`}
                        title={child.name}
                      >
                        <span className="flex items-center justify-between gap-2 text-xs">
                          <span className="truncate text-[var(--text-secondary)]">{child.name}</span>
                          <span className="num shrink-0 text-[11px] text-muted">{formatBytes(child.sizeBytes)}</span>
                        </span>
                        <span className="mt-1 block h-0.5 overflow-hidden rounded-full bg-[var(--track)]" aria-hidden="true">
                          <span
                            className="block h-full rounded-full"
                            style={{
                              width: `${Math.max(2, (child.sizeBytes / largest) * 100)}%`,
                              background: categories[child.category].accent,
                            }}
                          />
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-xs text-muted">
                {canOpen ? "Double-click or click Drill into folder to inspect contents." : "This folder is empty."}
              </p>
            )}
          </section>
        )}
      </div>

      {/* Actions */}
      <div className="mt-3 grid shrink-0 gap-1.5 border-t border-[var(--border-hairline)] pt-2.5">
        {canOpen && (
          <button className={actionClass} type="button" disabled={busy} onClick={() => onOpen(node.id)}>
            <Folder size={13} className="text-[var(--sky)]" aria-hidden="true" />
            {group ? "Open grouped view" : "Drill into folder"}
          </button>
        )}
        <div className={`grid gap-1.5 ${canRescan && canExclude ? "grid-cols-3" : "grid-cols-2"}`}>
          <button
            className={actionClass}
            type="button"
            disabled={busy || !path}
            onClick={() => { if (path) onReveal(path); }}
          >
            <FolderOpen size={13} className="shrink-0" aria-hidden="true" />
            <span className="truncate">Explorer</span>
          </button>
          {canRescan && (
            <button
              className={actionClass}
              type="button"
              disabled={busy}
              onClick={() => onRescan(node)}
            >
              <RefreshCw size={13} className="shrink-0" aria-hidden="true" />
              <span className="truncate">Rescan</span>
            </button>
          )}
          <button
            className={actionClass}
            type="button"
            disabled={busy || !canExclude}
            onClick={() => onExclude(node)}
          >
            <EyeOff size={13} className="shrink-0" aria-hidden="true" />
            <span className="truncate">Hide</span>
          </button>
        </div>
        <button
          className={`${actionClass} text-[var(--rose)]`}
          type="button"
          disabled={busy || !canRecycle}
          onClick={onRecycleSingle}
          title={!canRecycle && path ? "Protected location" : undefined}
        >
          <Trash2 size={13} aria-hidden="true" /> Move to Recycle Bin
        </button>
        {message && <p className="text-[11px] text-muted" role="status">{message}</p>}
      </div>
    </aside>
  );
}
