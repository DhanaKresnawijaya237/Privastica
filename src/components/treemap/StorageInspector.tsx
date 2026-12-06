import { Copy, File, Folder, FolderOpen, HardDrive, Layers, Trash2 } from "lucide-react";
import type { StorageNode } from "../../contracts/storage";
import { categories, formatBytes, formatCount, formatShare, isSmallFilesGroup } from "./colors";

interface Props {
  node: StorageNode;
  path: string | null;
  contents: StorageNode;
  children: StorageNode[];
  driveBytes: number;
  selectedId?: number;
  canOpen: boolean;
  busy: boolean;
  canRecycle: boolean;
  message: string;
  onSelect: (node: StorageNode) => void;
  onOpen: (id: number) => void;
  onCopy: (path: string) => void;
  onReveal: (path: string) => void;
  onRecycle: () => void;
}

const actionClass = "flex min-h-9 cursor-pointer items-center gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-inset)] px-2.5 text-left text-xs text-[var(--text-secondary)] enabled:hover:border-[var(--border-hover)] enabled:hover:bg-surface disabled:cursor-default disabled:opacity-40";

export function StorageInspector({ node, path, contents, children, driveBytes, selectedId, canOpen, busy,
  canRecycle, message, onSelect, onOpen, onCopy, onReveal, onRecycle }: Props) {
  const group = isSmallFilesGroup(node.name);
  const details = categories[node.category];
  const Icon = group ? Layers : node.parentId === null ? HardDrive : node.isDir ? Folder : File;
  const groupContents = isSmallFilesGroup(contents.name);
  const displayed = groupContents ? children : children.slice(0, 10);
  const largest = children[0]?.sizeBytes || 1;

  return (
    <aside aria-label="Storage inspector"
      className="space-y-4 rounded-[var(--radius-card)] border border-[var(--border-hairline)] border-t-[var(--border-top-edge)] bg-panel p-4">
      <div className="flex items-center gap-2.5">
        <span className="grid size-9 shrink-0 place-items-center rounded-md border border-[var(--border-hairline)] bg-[var(--bg-inset)]"
          style={{ color: details.accent }}><Icon size={17} aria-hidden="true" /></span>
        <div className="min-w-0">
          <p className="text-xs text-muted">{node.parentId === null ? "Drive" : group ? "Grouped files" : node.isDir ? "Folder" : "File"}</p>
          <h2 className="wrap-anywhere text-[15px] leading-tight font-medium">{node.name}</h2>
        </div>
      </div>
      {path && (
        <div className="flex items-start gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-inset)] p-2">
          <p className="num min-w-0 flex-1 wrap-anywhere text-xs text-[var(--text-secondary)]">{path}</p>
          <button type="button" aria-label="Copy path" title="Copy path" onClick={() => onCopy(path)}
            className="shrink-0 cursor-pointer rounded text-muted hover:text-[var(--text-primary)]">
            <Copy size={14} aria-hidden="true" />
          </button>
        </div>
      )}
      <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
        <div className="col-span-2 min-w-0">
          <dt className="text-xs text-muted">Size</dt>
          <dd className="num text-xl">{formatBytes(node.sizeBytes)}</dd>
          <dd className="num text-xs text-muted">{formatCount.format(node.sizeBytes)} bytes</dd>
        </div>
        <div><dt className="text-xs text-muted">Of drive</dt><dd className="num text-sm">{formatShare(node.sizeBytes, driveBytes)}</dd></div>
        <div><dt className="text-xs text-muted">Files</dt><dd className="num text-sm">{formatCount.format(node.fileCount)}</dd></div>
        <div className="col-span-2"><dt className="sr-only">Category</dt>
          <dd><span className="status-tag" style={{ color: details.accent }}>{details.label}</span></dd>
        </div>
      </dl>
      {contents.isDir && (
        <section className="border-t border-[var(--border-hairline)] pt-3" aria-label={groupContents ? "Small items" : "Top contents"}>
          <h3 className="mb-2 text-[13px] font-medium text-[var(--text-secondary)]">
            {groupContents ? "Small items" : "Top contents"}
            {contents.id !== node.id && <span className="ml-2 text-xs font-normal text-muted">{contents.name}</span>}
          </h3>
          {displayed.length > 0 ? (
            <ul className="max-h-63 space-y-1 overflow-y-auto pr-1">
              {displayed.map((child) => (
                <li key={child.id}>
                  <button type="button" aria-pressed={selectedId === child.id} onClick={() => onSelect(child)}
                    onDoubleClick={() => { if (child.isDir) onOpen(child.id); }}
                    className="block w-full cursor-pointer rounded-md border border-transparent px-1.5 py-1 text-left hover:bg-surface aria-pressed:border-[var(--border-hover)] aria-pressed:bg-[var(--sky-fill)]"
                    title={child.name}>
                    <span className="flex items-center justify-between gap-2 text-xs">
                      <span className="truncate text-[var(--text-secondary)]">{child.name}</span>
                      <span className="num shrink-0 text-[11px] text-muted">{formatBytes(child.sizeBytes)}</span>
                    </span>
                    <span className="mt-1 block h-0.5 overflow-hidden rounded-full bg-[var(--track)]" aria-hidden="true">
                      <span className="block h-full rounded-full" style={{ width: `${child.sizeBytes / largest * 100}%`, background: categories[child.category].accent }} />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : <p className="text-xs text-muted">{canOpen ? "Open this folder to view its contents." : "This folder is empty."}</p>}
        </section>
      )}
      <div className="grid gap-1.5 border-t border-[var(--border-hairline)] pt-3">
        {canOpen && <button className={actionClass} type="button" disabled={busy} onClick={() => onOpen(node.id)}>
          <Folder size={14} aria-hidden="true" /> {group ? "Open small items" : "Open folder"}
        </button>}
        <button className={actionClass} type="button" disabled={busy || !path} onClick={() => { if (path) onReveal(path); }}>
          <FolderOpen size={14} aria-hidden="true" /> Reveal in Explorer
        </button>
        <button className={actionClass} type="button" disabled={busy || !canRecycle} onClick={onRecycle}
          title={!canRecycle && path ? "Protected location" : undefined}>
          <Trash2 size={14} aria-hidden="true" /> Move to Recycle Bin
        </button>
        {message && <p className="text-xs text-muted" role="status">{message}</p>}
      </div>
    </aside>
  );
}
