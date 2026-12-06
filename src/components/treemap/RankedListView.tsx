import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, Check, File, Folder, Layers } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { FileCategory, StorageNode } from "../../contracts/storage";
import { categories, formatAge, formatBytes, formatCount, formatShare, isSmallFilesGroup } from "./colors";

type SortKey = "name" | "size" | "share" | "files" | "age" | "category";

interface Props {
  root: StorageNode;
  nodes: ReadonlyMap<number, StorageNode>;
  selectedIds: number[];
  hoveredNodeId: number | null;
  excludedIds: number[];
  category: FileCategory | null;
  query: string;
  searchMatchIds: ReadonlySet<number> | null;
  compact?: boolean;
  onSelect: (node: StorageNode) => void;
  onToggleSelect: (node: StorageNode) => void;
  onHover: (id: number | null) => void;
  onOpen: (id: number) => void;
  onContextMenu: (node: StorageNode, clientX: number, clientY: number) => void;
}

export function RankedListView({
  root,
  nodes,
  selectedIds,
  hoveredNodeId,
  excludedIds,
  category,
  query,
  searchMatchIds,
  compact = false,
  onSelect,
  onToggleSelect,
  onHover,
  onOpen,
  onContextMenu,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [sortKey, setSortKey] = useState<SortKey>("size");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [paneWidth, setPaneWidth] = useState(720);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const update = () => {
      const next = Math.round(el.clientWidth);
      if (next > 0) setPaneWidth((prev) => (Math.abs(prev - next) >= 4 ? next : prev));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const showExtendedCols = paneWidth >= 620;
  const showFilesCol = paneWidth >= 460;
  const gridColsClass = showExtendedCols
    ? "grid-cols-[28px_minmax(140px,1.8fr)_minmax(108px,1fr)_60px_64px_70px_76px]"
    : showFilesCol
      ? "grid-cols-[28px_minmax(130px,1.8fr)_minmax(96px,1fr)_58px_62px]"
      : "grid-cols-[28px_minmax(110px,1.8fr)_minmax(86px,1fr)_54px]";

  const excludedSet = useMemo(() => new Set(excludedIds), [excludedIds]);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const rows = useMemo(() => {
    const items: StorageNode[] = [];
    for (const id of root.childrenIds) {
      if (excludedSet.has(id)) continue;
      const child = nodes.get(id);
      if (!child) continue;
      if (category && child.category !== category) continue;
      if (query && !child.name.toLowerCase().includes(query) && !searchMatchIds?.has(child.id)) continue;
      items.push(child);
    }

    const mult = sortDir === "asc" ? 1 : -1;
    items.sort((a, b) => {
      switch (sortKey) {
        case "name": return a.name.localeCompare(b.name) * mult;
        case "size":
        case "share": return (a.sizeBytes - b.sizeBytes) * mult;
        case "files": return (a.fileCount - b.fileCount) * mult;
        case "age": return ((a.modifiedUnix ?? 0) - (b.modifiedUnix ?? 0)) * mult;
        case "category": return a.category.localeCompare(b.category) * mult;
      }
    });
    return items;
  }, [root, nodes, excludedSet, category, query, searchMatchIds, sortKey, sortDir]);

  const maxSize = useMemo(
    () => rows.reduce((max, item) => Math.max(max, item.sizeBytes), 1),
    [rows],
  );

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 36,
    overscan: 12,
  });

  function toggleSort(key: SortKey) {
    if (sortKey === key) {
      setSortDir((prev) => (prev === "desc" ? "asc" : "desc"));
    } else {
      setSortKey(key);
      setSortDir(key === "name" || key === "category" ? "asc" : "desc");
    }
  }

  const SortIcon = ({ col }: { col: SortKey }) =>
    sortKey === col
      ? (sortDir === "desc" ? <ArrowDown size={11} aria-hidden="true" /> : <ArrowUp size={11} aria-hidden="true" />)
      : null;

  return (
    <div
      ref={hostRef}
      className={`flex ${compact ? "min-h-[150px]" : "min-h-[200px]"} flex-1 flex-col overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-inset)]`}
    >
      <div
        className={`grid shrink-0 ${gridColsClass} items-center gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-card)] px-2.5 py-1.5 text-[11px] font-medium text-muted`}
        role="row"
      >
        <span aria-hidden="true" />
        <button type="button" onClick={() => toggleSort("name")} className="flex cursor-pointer items-center gap-1 text-left hover:text-[var(--text-primary)]">
          Name <SortIcon col="name" />
        </button>
        <button type="button" onClick={() => toggleSort("size")} className="flex cursor-pointer items-center gap-1 text-left hover:text-[var(--text-primary)]">
          Size <SortIcon col="size" />
        </button>
        <button type="button" onClick={() => toggleSort("share")} className="flex cursor-pointer items-center justify-end gap-1 hover:text-[var(--text-primary)]">
          Share <SortIcon col="share" />
        </button>
        {showFilesCol && (
          <button type="button" onClick={() => toggleSort("files")} className="flex cursor-pointer items-center justify-end gap-1 hover:text-[var(--text-primary)]">
            Files <SortIcon col="files" />
          </button>
        )}
        {showExtendedCols && (
          <>
            <button type="button" onClick={() => toggleSort("age")} className="flex cursor-pointer items-center justify-end gap-1 hover:text-[var(--text-primary)]">
              Modified <SortIcon col="age" />
            </button>
            <button type="button" onClick={() => toggleSort("category")} className="flex cursor-pointer items-center justify-end gap-1 hover:text-[var(--text-primary)]">
              Type <SortIcon col="category" />
            </button>
          </>
        )}
      </div>

      {rows.length === 0 ? (
        <div className="grid flex-1 place-items-center p-6 text-xs text-muted">
          No items match the current view filter.
        </div>
      ) : (
        <div ref={scrollRef} className="storage-scroll flex-1 overflow-y-auto" role="list" aria-label="Ranked storage items">
          <div style={{ height: `${virtualizer.getTotalSize()}px`, position: "relative", width: "100%" }}>
            {virtualizer.getVirtualItems().map((vRow) => {
              const node = rows[vRow.index];
              const isSelected = selectedSet.has(node.id);
              const isHovered = hoveredNodeId === node.id;
              const group = isSmallFilesGroup(node.name);
              const Icon = group ? Layers : node.isDir ? Folder : File;
              const cat = categories[node.category];
              const barPct = Math.max(1, (node.sizeBytes / maxSize) * 100);

              return (
                <div
                  key={node.id}
                  role="listitem"
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: `${vRow.size}px`,
                    transform: `translateY(${vRow.start}px)`,
                  }}
                  onMouseEnter={() => onHover(node.id)}
                  onMouseLeave={() => onHover(null)}
                  onClick={(event) => {
                    if (event.ctrlKey || event.metaKey) onToggleSelect(node);
                    else onSelect(node);
                  }}
                  onDoubleClick={() => { if (node.isDir) onOpen(node.id); }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    onContextMenu(node, event.clientX, event.clientY);
                  }}
                  className={`grid cursor-pointer ${gridColsClass} items-center gap-2 border-b border-[rgba(255,255,255,0.03)] px-2.5 text-xs transition-colors ${
                    isSelected
                      ? "bg-[var(--sky-fill)] text-[var(--text-primary)]"
                      : isHovered
                        ? "bg-[var(--bg-card-hover)] text-[var(--text-primary)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-card-hover)]"
                  }`}
                >
                  <button
                    type="button"
                    aria-label={isSelected ? `Deselect ${node.name}` : `Select ${node.name}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      onToggleSelect(node);
                    }}
                    className={`grid size-4 cursor-pointer place-items-center rounded border ${
                      isSelected
                        ? "border-[var(--sky)] bg-[var(--sky)] text-[#091119]"
                        : "border-[var(--border-hover)] bg-transparent text-transparent hover:border-[var(--sky)]"
                    }`}
                  >
                    <Check size={11} strokeWidth={3} aria-hidden="true" />
                  </button>

                  <span className="flex min-w-0 items-center gap-2">
                    <Icon size={14} className="shrink-0" style={{ color: cat.accent }} aria-hidden="true" />
                    <span className="truncate font-medium" title={`${node.name} · ${cat.label} · ${formatAge(node.modifiedUnix)}`}>
                      {node.name}
                    </span>
                  </span>

                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="num text-[11.5px] text-[var(--text-primary)]">{formatBytes(node.sizeBytes)}</span>
                    <span className="block h-1 w-full overflow-hidden rounded-full bg-[var(--track)]" aria-hidden="true">
                      <span className="block h-full rounded-full" style={{ width: `${barPct}%`, backgroundColor: cat.accent }} />
                    </span>
                  </span>

                  <span className="num text-right text-[11px] text-muted">
                    {formatShare(node.sizeBytes, root.sizeBytes)}
                  </span>

                  {showFilesCol && (
                    <span className="num text-right text-[11px] text-muted">
                      {formatCount.format(node.fileCount)}
                    </span>
                  )}

                  {showExtendedCols && (
                    <>
                      <span className="num text-right text-[11px] text-muted">
                        {formatAge(node.modifiedUnix)}
                      </span>

                      <span className="text-right">
                        <span className="status-tag text-[10px]" style={{ color: cat.accent }}>
                          {cat.label}
                        </span>
                      </span>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
