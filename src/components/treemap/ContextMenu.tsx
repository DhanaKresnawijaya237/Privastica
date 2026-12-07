import { Copy, EyeOff, Folder, FolderOpen, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { StorageNode } from "../../contracts/storage";
import { formatBytes } from "./colors";

export interface ContextMenuState {
  node: StorageNode;
  x: number;
  y: number;
}

interface Props {
  menu: ContextMenuState;
  path: string | null;
  canDrill: boolean;
  canRescan: boolean;
  canExclude: boolean;
  canRecycle: boolean;
  hasCustomLayout?: boolean;
  onClose: () => void;
  onDrill: (node: StorageNode) => void;
  onRescan: (node: StorageNode) => void;
  onReveal: (path: string) => void;
  onCopyPath: (path: string) => void;
  onExclude: (node: StorageNode) => void;
  onRecycle: (node: StorageNode) => void;
  onResetLayout?: () => void;
}

export function ContextMenu({
  menu,
  path,
  canDrill,
  canRescan,
  canExclude,
  canRecycle,
  hasCustomLayout = false,
  onClose,
  onDrill,
  onRescan,
  onReveal,
  onCopyPath,
  onExclude,
  onRecycle,
  onResetLayout,
}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: menu.x, top: menu.y });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    const left = Math.max(pad, Math.min(menu.x, window.innerWidth - rect.width - pad));
    const top = Math.max(pad, Math.min(menu.y, window.innerHeight - rect.height - pad));
    setPos({ left, top });
  }, [menu.x, menu.y]);

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);

  const { node } = menu;

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={`Actions for ${node.name}`}
      className="storage-context-menu"
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="mb-1 rounded-md bg-[var(--bg-inset)] px-2 py-1.5">
        <div className="truncate text-xs font-medium text-[var(--text-primary)]">{node.name}</div>
        <div className="num text-[11px] text-muted">{formatBytes(node.sizeBytes)}</div>
      </div>

      {canDrill && (
        <button
          type="button"
          role="menuitem"
          className="storage-context-item"
          onClick={() => { onDrill(node); onClose(); }}
        >
          <Folder size={13} className="text-[var(--sky)]" aria-hidden="true" />
          Drill Into Folder
        </button>
      )}

      {canRescan && (
        <button
          type="button"
          role="menuitem"
          className="storage-context-item"
          onClick={() => { onRescan(node); onClose(); }}
        >
          <RefreshCw size={13} className="text-muted" aria-hidden="true" />
          Rescan This Folder
        </button>
      )}

      <button
        type="button"
        role="menuitem"
        disabled={!path}
        className="storage-context-item"
        onClick={() => { if (path) onReveal(path); onClose(); }}
      >
        <FolderOpen size={13} className="text-muted" aria-hidden="true" />
        Reveal in Explorer
      </button>

      <button
        type="button"
        role="menuitem"
        disabled={!path}
        className="storage-context-item"
        onClick={() => { if (path) onCopyPath(path); onClose(); }}
      >
        <Copy size={13} className="text-muted" aria-hidden="true" />
        Copy Full Path
      </button>

      {canExclude && (
        <button
          type="button"
          role="menuitem"
          className="storage-context-item"
          onClick={() => { onExclude(node); onClose(); }}
        >
          <EyeOff size={13} className="text-muted" aria-hidden="true" />
          Temporarily Exclude from View
        </button>
      )}

      {hasCustomLayout && onResetLayout && (
        <button
          type="button"
          role="menuitem"
          className="storage-context-item"
          onClick={() => { onResetLayout(); onClose(); }}
        >
          <RotateCcw size={13} className="text-[var(--sky)]" aria-hidden="true" />
          Reset layout
        </button>
      )}

      <div className="my-1 h-px bg-[rgba(255,255,255,0.05)]" />

      <button
        type="button"
        role="menuitem"
        disabled={!canRecycle}
        title={!canRecycle && path ? "Protected location" : undefined}
        className="storage-context-item danger"
        onClick={() => { if (canRecycle) onRecycle(node); onClose(); }}
      >
        <Trash2 size={13} aria-hidden="true" />
        Move to Recycle Bin
      </button>
    </div>
  );
}
