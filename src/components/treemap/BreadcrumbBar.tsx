import {
  ArrowUp,
  ChevronRight,
  Columns2,
  EyeOff,
  File,
  Folder,
  LayoutGrid,
  List,
  PanelRightClose,
  PanelRightOpen,
  Search,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type {
  FileCategory,
  StorageBreadcrumb,
  StorageGroupBy,
  StorageSearchHit,
} from "../../contracts/storage";
import type { DepthMode, ViewMode } from "../../stores/storageStore";
import { categories, categoryKeys, formatBytes, formatShare } from "./colors";

interface Props {
  trail: StorageBreadcrumb[];
  categoryBytes: Partial<Record<FileCategory, number>>;
  totalBytes: number;
  category: FileCategory | null;
  groupBy: StorageGroupBy;
  depthMode: DepthMode;
  viewMode: ViewMode;
  inspectorCollapsed: boolean;
  excludedCount: number;
  query: string;
  searchHits: StorageSearchHit[];
  searchTruncated: boolean;
  searching: boolean;
  disabled: boolean;
  onNavigate: (id: number) => void;
  onUp: () => void;
  onCategory: (category: FileCategory | null) => void;
  onGroupBy: (groupBy: StorageGroupBy) => void;
  onDepthMode: (depth: DepthMode) => void;
  onViewMode: (mode: ViewMode) => void;
  onToggleInspector: () => void;
  onClearExcluded: () => void;
  onQuery: (query: string) => void;
  onJumpToHit: (hit: StorageSearchHit) => void;
}

const groupOptions: { id: StorageGroupBy; label: string }[] = [
  { id: "folders", label: "Folders" },
  { id: "category", label: "Category" },
  { id: "extension", label: "Extension" },
  { id: "age", label: "File Age" },
];

const depthOptions: { id: DepthMode; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: 1, label: "1" },
  { id: 2, label: "2" },
  { id: 3, label: "3" },
];

export function BreadcrumbBar({
  trail,
  categoryBytes,
  totalBytes,
  category,
  groupBy,
  depthMode,
  viewMode,
  inspectorCollapsed,
  excludedCount,
  query,
  searchHits,
  searchTruncated,
  searching,
  disabled,
  onNavigate,
  onUp,
  onCategory,
  onGroupBy,
  onDepthMode,
  onViewMode,
  onToggleInspector,
  onClearExcluded,
  onQuery,
  onJumpToHit,
}: Props) {
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const searchWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(event.target as Node)) {
        setDropdownOpen(false);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    return () => window.removeEventListener("pointerdown", handlePointerDown);
  }, []);

  const showDropdown = dropdownOpen && query.trim().length > 0;

  return (
    <div className="shrink-0 space-y-2 border-b border-[var(--border-hairline)] px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <nav aria-label="Storage path" className="flex min-w-0 flex-1 items-center gap-1.5">
          <button
            type="button"
            aria-label="Up one folder"
            title="Up one folder (Backspace)"
            className="grid size-7.5 shrink-0 cursor-pointer place-items-center rounded-md border border-[var(--border-hairline)] bg-[var(--bg-inset)] text-muted hover:border-[var(--border-hover)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-40"
            disabled={disabled || trail.length < 2}
            onClick={onUp}
          >
            <ArrowUp size={14} aria-hidden="true" />
          </button>
          <ol className="flex min-w-0 flex-wrap items-center gap-0.5">
            {trail.map(({ id, name, sizeBytes }, index) => {
              const current = index === trail.length - 1;
              return (
                <li key={id} className="flex min-w-0 max-w-full items-center gap-0.5">
                  {index > 0 && <ChevronRight size={12} className="shrink-0 text-muted" aria-hidden="true" />}
                  <button
                    type="button"
                    title={name}
                    aria-current={current ? "location" : undefined}
                    disabled={disabled || current}
                    onClick={() => onNavigate(id)}
                    className="flex h-7 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-[12.5px] text-[var(--text-secondary)] enabled:cursor-pointer enabled:hover:bg-surface aria-current:font-medium aria-current:text-[var(--text-primary)]"
                  >
                    <span className="max-w-[180px] truncate">{name}</span>
                    <span className="num shrink-0 text-[10.5px] text-muted">{formatBytes(sizeBytes)}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* View Mode Switcher */}
          <div className="storage-segmented" role="group" aria-label="Workspace view mode">
            <button
              type="button"
              aria-pressed={viewMode === "treemap"}
              title="Treemap view"
              onClick={() => onViewMode("treemap")}
            >
              <LayoutGrid size={12} aria-hidden="true" />
              <span className="hidden sm:inline">Treemap</span>
            </button>
            <button
              type="button"
              aria-pressed={viewMode === "list"}
              title="Ranked list view"
              onClick={() => onViewMode("list")}
            >
              <List size={12} aria-hidden="true" />
              <span className="hidden sm:inline">Ranked List</span>
            </button>
            <button
              type="button"
              aria-pressed={viewMode === "split"}
              title="Split Treemap + Ranked List"
              onClick={() => onViewMode("split")}
            >
              <Columns2 size={12} aria-hidden="true" />
              <span className="hidden md:inline">Split</span>
            </button>
          </div>

          {/* Group-By Pivot */}
          <div className="storage-segmented" role="group" aria-label="Group storage by">
            {groupOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={disabled}
                aria-pressed={groupBy === opt.id}
                onClick={() => onGroupBy(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Adaptive Depth */}
          {viewMode !== "list" && groupBy === "folders" && (
            <div className="storage-segmented" role="group" aria-label="Treemap depth" title="Treemap nesting depth">
              <span className="px-1.5 text-[10.5px] text-[var(--text-caption)]">Depth</span>
              {depthOptions.map((opt) => (
                <button
                  key={String(opt.id)}
                  type="button"
                  disabled={disabled}
                  aria-pressed={depthMode === opt.id}
                  onClick={() => onDepthMode(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          {/* Global Deep Search */}
          <div ref={searchWrapRef} className="relative">
            <label className="flex h-7.5 w-44 items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-inset)] px-2 text-muted focus-within:w-56 focus-within:border-[var(--sky)] transition-all">
              <Search size={13} className="shrink-0" aria-hidden="true" />
              <input
                aria-label="Search files and folders across drive"
                placeholder="Search drive…"
                type="text"
                value={query}
                onFocus={() => setDropdownOpen(true)}
                onChange={(event) => {
                  onQuery(event.currentTarget.value);
                  setDropdownOpen(true);
                }}
                className="min-w-0 flex-1 bg-transparent text-xs text-[var(--text-primary)] outline-none placeholder:text-muted"
              />
              {query && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => { onQuery(""); setDropdownOpen(false); }}
                  className="cursor-pointer text-muted hover:text-[var(--text-primary)]"
                >
                  <X size={12} aria-hidden="true" />
                </button>
              )}
            </label>

            {showDropdown && (
              <div
                className="storage-scroll absolute right-0 z-40 mt-1.5 max-h-72 w-80 overflow-y-auto rounded-lg border border-[var(--border-hover)] bg-[rgba(13,18,27,0.98)] p-1.5 shadow-2xl backdrop-blur-md"
                role="listbox"
                aria-label="Search results"
              >
                <div className="flex items-center justify-between px-2 py-1 text-[10.5px] text-muted">
                  <span>
                    {searching
                      ? "Searching drive…"
                      : searchHits.length > 0
                        ? `${searchHits.length}${searchTruncated ? "+" : ""} matches`
                        : "No matching files or folders"}
                  </span>
                  <span className="text-[var(--text-caption)]">Click to jump</span>
                </div>
                {searchHits.map((hit) => {
                  const Icon = hit.node.isDir ? Folder : File;
                  const accent = categories[hit.node.category].accent;
                  return (
                    <button
                      key={`${hit.node.id}-${hit.path}`}
                      type="button"
                      role="option"
                      onClick={() => {
                        onJumpToHit(hit);
                        setDropdownOpen(false);
                      }}
                      className="flex w-full cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-card-hover)]"
                    >
                      <Icon size={13} className="mt-0.5 shrink-0" style={{ color: accent }} aria-hidden="true" />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center justify-between gap-2 text-xs">
                          <span className="truncate font-medium text-[var(--text-primary)]">{hit.node.name}</span>
                          <span className="num shrink-0 text-[11px]" style={{ color: accent }}>
                            {formatBytes(hit.node.sizeBytes)}
                          </span>
                        </span>
                        <span className="block truncate text-[10.5px] text-muted">{hit.path}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Inspector Collapse Toggle */}
          <button
            type="button"
            onClick={onToggleInspector}
            aria-pressed={!inspectorCollapsed}
            title={inspectorCollapsed ? "Show inspector panel" : "Hide inspector panel (100% width)"}
            className="grid size-7.5 cursor-pointer place-items-center rounded-md border border-[var(--border-hairline)] bg-[var(--bg-inset)] text-muted hover:border-[var(--border-hover)] hover:text-[var(--text-primary)]"
          >
            {inspectorCollapsed ? <PanelRightOpen size={14} aria-hidden="true" /> : <PanelRightClose size={14} aria-hidden="true" />}
          </button>
        </div>
      </div>

      {/* Category Totals Legend + Excluded Chip */}
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Highlight a storage category">
        {categoryKeys
          .filter((key) => (categoryBytes[key] ?? 0) > 0 || key === category)
          .map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={category === key}
              onClick={() => onCategory(category === key ? null : key)}
              className="flex h-6 cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border-hairline)] px-2 text-[11px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-hover)] aria-pressed:border-[var(--sky)] aria-pressed:bg-[var(--sky-fill)]"
            >
              <span className="size-2 rounded-xs" style={{ backgroundColor: categories[key].accent }} aria-hidden="true" />
              <span>{categories[key].label}</span>
              <span className="num text-[10.5px] text-muted">{formatShare(categoryBytes[key] ?? 0, totalBytes)}</span>
            </button>
          ))}

        {excludedCount > 0 && (
          <button
            type="button"
            onClick={onClearExcluded}
            className="ml-auto inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md border border-[var(--amber)] bg-[rgba(232,168,76,0.12)] px-2 text-[11px] font-medium text-[var(--amber)] hover:bg-[rgba(232,168,76,0.2)]"
            title="Restore temporarily hidden folders"
          >
            <EyeOff size={11} aria-hidden="true" />
            <span>{excludedCount} hidden · Reset</span>
          </button>
        )}
      </div>
    </div>
  );
}
