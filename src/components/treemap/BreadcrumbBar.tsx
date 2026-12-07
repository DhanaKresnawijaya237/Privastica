import {
  ArrowUp,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Columns2,
  EyeOff,
  File,
  Folder,
  LayoutGrid,
  List,
  MoreHorizontal,
  PanelRightClose,
  PanelRightOpen,
  RotateCcw,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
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
  filtersExpanded: boolean;
  activeFilterCount: number;
  excludedCount: number;
  hasCustomLayout?: boolean;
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
  onToggleFilters: () => void;
  onClearExcluded: () => void;
  onResetLayout?: () => void;
  onQuery: (query: string) => void;
  onJumpToHit: (hit: StorageSearchHit) => void;
}

const groupOptions: { id: StorageGroupBy; label: string }[] = [
  { id: "folders", label: "Folders" },
  { id: "category", label: "Category" },
  { id: "extension", label: "Extension" },
  { id: "age", label: "Age" },
];

const depthOptions: { id: DepthMode; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: 1, label: "1" },
  { id: 2, label: "2" },
  { id: 3, label: "3" },
];

interface AnchorRect {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
}

function clampPopover(anchor: DOMRect, preferredWidth: number, alignRight: boolean): AnchorRect {
  const pad = 8;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const width = Math.min(preferredWidth, Math.max(200, vw - pad * 2));
  const rawLeft = alignRight ? anchor.right - width : anchor.left;
  const left = Math.max(pad, Math.min(rawLeft, vw - width - pad));
  const top = Math.min(anchor.bottom + 6, vh - 120);
  const maxHeight = Math.max(120, Math.min(320, vh - top - pad));
  return { left, top, width, maxHeight };
}

export function BreadcrumbBar({
  trail,
  categoryBytes,
  totalBytes,
  category,
  groupBy,
  depthMode,
  viewMode,
  inspectorCollapsed,
  filtersExpanded,
  activeFilterCount,
  excludedCount,
  hasCustomLayout = false,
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
  onToggleFilters,
  onClearExcluded,
  onResetLayout,
  onQuery,
  onJumpToHit,
}: Props) {
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [dropdownPos, setDropdownPos] = useState<AnchorRect | null>(null);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [overflowPos, setOverflowPos] = useState<AnchorRect | null>(null);

  const searchWrapRef = useRef<HTMLDivElement>(null);
  const searchDropdownRef = useRef<HTMLDivElement>(null);
  const overflowBtnRef = useRef<HTMLButtonElement>(null);
  const overflowMenuRef = useRef<HTMLDivElement>(null);

  const showDropdown = filtersExpanded && dropdownOpen && query.trim().length > 0;
  const collapseMiddle = trail.length > 5;
  const collapsedAncestors = collapseMiddle ? trail.slice(1, -3) : [];
  const trailingCrumbs = collapseMiddle ? trail.slice(-3) : trail.slice(1);

  const repositionSearch = useCallback(() => {
    const el = searchWrapRef.current;
    if (!el) return;
    setDropdownPos(clampPopover(el.getBoundingClientRect(), 340, true));
  }, []);

  const repositionOverflow = useCallback(() => {
    const el = overflowBtnRef.current;
    if (!el) return;
    setOverflowPos(clampPopover(el.getBoundingClientRect(), 260, false));
  }, []);

  useLayoutEffect(() => {
    if (!showDropdown) return;
    repositionSearch();
  }, [showDropdown, query, searchHits.length, repositionSearch]);

  useLayoutEffect(() => {
    if (!overflowOpen) return;
    repositionOverflow();
  }, [overflowOpen, trail.length, repositionOverflow]);

  useEffect(() => {
    if (!filtersExpanded) setDropdownOpen(false);
  }, [filtersExpanded]);

  useEffect(() => {
    if (!showDropdown && !overflowOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        showDropdown
        && !searchWrapRef.current?.contains(target)
        && !searchDropdownRef.current?.contains(target)
      ) {
        setDropdownOpen(false);
      }
      if (
        overflowOpen
        && !overflowBtnRef.current?.contains(target)
        && !overflowMenuRef.current?.contains(target)
      ) {
        setOverflowOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setDropdownOpen(false);
        setOverflowOpen(false);
      }
    };
    const handleReposition = () => {
      if (showDropdown) repositionSearch();
      if (overflowOpen) repositionOverflow();
    };
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", handleReposition);
    window.addEventListener("scroll", handleReposition, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", handleReposition);
      window.removeEventListener("scroll", handleReposition, true);
    };
  }, [showDropdown, overflowOpen, repositionSearch, repositionOverflow]);

  useEffect(() => {
    setOverflowOpen(false);
  }, [trail]);

  const rootCrumb = trail[0];

  const renderCrumb = (crumb: StorageBreadcrumb, isCurrent: boolean, isRoot = false) => (
    <button
      type="button"
      title={`${crumb.name} (${formatBytes(crumb.sizeBytes)})`}
      aria-current={isCurrent ? "location" : undefined}
      disabled={disabled || isCurrent}
      onClick={() => onNavigate(crumb.id)}
      className={`flex h-7 items-center gap-1.5 rounded-md px-1.5 text-[12.5px] text-[var(--text-secondary)] enabled:cursor-pointer enabled:hover:bg-surface aria-current:font-medium aria-current:text-[var(--text-primary)] ${
        isRoot ? "shrink-0" : "min-w-0"
      }`}
    >
      <span className={isRoot ? "whitespace-nowrap" : "max-w-[170px] truncate"}>{crumb.name}</span>
      <span className="num shrink-0 whitespace-nowrap rounded bg-[var(--bg-inset)] px-1 py-0.5 text-[10px] leading-none text-muted">
        {formatBytes(crumb.sizeBytes)}
      </span>
    </button>
  );

  return (
    <div className="shrink-0 space-y-2 bg-[var(--bg-card)] px-3 py-2">
      {/* Row 1: Dedicated Full-Width Path Bar + Filters Latch + Inspector Toggle */}
      <div className="flex min-w-0 items-center justify-between gap-2">
        <nav aria-label="Storage path" className="flex min-w-0 flex-1 items-center gap-1.5">
          <button
            type="button"
            aria-label="Up one folder"
            title="Up one folder (Backspace)"
            className="grid size-7.5 shrink-0 cursor-pointer place-items-center rounded-md bg-[var(--bg-inset)] text-muted transition-colors hover:bg-[var(--bg-card-hover)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-40"
            disabled={disabled || trail.length < 2}
            onClick={onUp}
          >
            <ArrowUp size={14} aria-hidden="true" />
          </button>

          <ol className="flex min-w-0 flex-1 flex-nowrap items-center gap-0.5 overflow-hidden">
            {rootCrumb && (
              <li key={rootCrumb.id} className="flex shrink-0 items-center gap-0.5">
                {renderCrumb(rootCrumb, trail.length === 1, true)}
              </li>
            )}

            {collapseMiddle && (
              <li className="flex shrink-0 items-center gap-0.5">
                <ChevronRight size={12} className="shrink-0 text-muted" aria-hidden="true" />
                <button
                  ref={overflowBtnRef}
                  type="button"
                  disabled={disabled}
                  aria-expanded={overflowOpen}
                  aria-haspopup="menu"
                  aria-label={`Show ${collapsedAncestors.length} parent folders`}
                  title={collapsedAncestors.map((c) => c.name).join(" › ")}
                  onClick={() => setOverflowOpen((prev) => !prev)}
                  className="flex h-7 shrink-0 cursor-pointer items-center rounded-md px-1.5 text-muted transition-colors hover:bg-[var(--bg-card-hover)] hover:text-[var(--text-primary)]"
                >
                  <MoreHorizontal size={14} aria-hidden="true" />
                </button>
              </li>
            )}

            {trailingCrumbs.map((crumb, index) => {
              const isCurrent = index === trailingCrumbs.length - 1;
              return (
                <li
                  key={crumb.id}
                  className={`flex items-center gap-0.5 ${isCurrent ? "min-w-[84px] shrink" : "min-w-[68px] shrink"}`}
                >
                  <ChevronRight size={12} className="shrink-0 text-muted" aria-hidden="true" />
                  {renderCrumb(crumb, isCurrent)}
                </li>
              );
            })}
          </ol>
        </nav>

        <div className="flex shrink-0 items-center gap-1.5">
          {/* Collapsible Filters & Controls Latch (mirrors DriveStrip latch) */}
          <button
            type="button"
            onClick={onToggleFilters}
            aria-expanded={filtersExpanded}
            title={filtersExpanded ? "Collapse filters and controls" : "Expand filters and controls"}
            className={`storage-hover-zoom flex h-7.5 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs transition-colors ${
              !filtersExpanded && activeFilterCount > 0
                ? "bg-[rgba(108,184,216,0.16)] text-[var(--sky)] hover:bg-[rgba(108,184,216,0.24)]"
                : "bg-[var(--bg-inset)] text-[var(--text-secondary)] hover:bg-[var(--bg-card-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <SlidersHorizontal size={12} className="shrink-0" aria-hidden="true" />
            <span className="hidden sm:inline">Filters</span>
            {!filtersExpanded && activeFilterCount > 0 && (
              <span className="num rounded-full bg-[rgba(108,184,216,0.24)] px-1.5 py-0.5 text-[10px] leading-none font-semibold text-[var(--sky)]">
                {activeFilterCount}
              </span>
            )}
            {filtersExpanded
              ? <ChevronUp size={13} className="shrink-0" aria-hidden="true" />
              : <ChevronDown size={13} className="shrink-0" aria-hidden="true" />}
          </button>

          {/* Inspector Collapse Toggle */}
          <button
            type="button"
            onClick={onToggleInspector}
            aria-pressed={!inspectorCollapsed}
            title={inspectorCollapsed ? "Show inspector panel" : "Hide inspector panel (100% width)"}
            className="grid size-7.5 shrink-0 cursor-pointer place-items-center rounded-md bg-[var(--bg-inset)] text-muted transition-colors hover:bg-[var(--bg-card-hover)] hover:text-[var(--text-primary)]"
          >
            {inspectorCollapsed ? <PanelRightOpen size={14} aria-hidden="true" /> : <PanelRightClose size={14} aria-hidden="true" />}
          </button>
        </div>
      </div>

      {filtersExpanded && (
        <>
          {/* Row 2: Dedicated Full-Width Controls Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {/* View Mode Switcher */}
              <div className="storage-segmented h-7.5" role="group" aria-label="Workspace view mode">
                <button
                  type="button"
                  aria-pressed={viewMode === "treemap"}
                  title="Treemap view"
                  onClick={() => onViewMode("treemap")}
                >
                  <LayoutGrid size={12} aria-hidden="true" />
                  <span>Treemap</span>
                </button>
                <button
                  type="button"
                  aria-pressed={viewMode === "list"}
                  title="Ranked list view"
                  onClick={() => onViewMode("list")}
                >
                  <List size={12} aria-hidden="true" />
                  <span>List</span>
                </button>
                <button
                  type="button"
                  aria-pressed={viewMode === "split"}
                  title="Split Treemap + Ranked List"
                  onClick={() => onViewMode("split")}
                >
                  <Columns2 size={12} aria-hidden="true" />
                  <span>Split</span>
                </button>
              </div>

              {/* Group-By Pivot */}
              <div className="storage-segmented h-7.5" role="group" aria-label="Group storage by">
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

              {/* Adaptive Depth (Folders + Treemap/Split only) */}
              {viewMode !== "list" && groupBy === "folders" && (
                <div className="storage-segmented h-7.5" role="group" aria-label="Treemap depth" title="Treemap nesting depth">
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

              {hasCustomLayout && onResetLayout && viewMode !== "list" && (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={onResetLayout}
                  title="Restore default squarified treemap layout"
                  className="storage-hover-zoom inline-flex h-7.5 shrink-0 cursor-pointer items-center gap-1.5 rounded-md bg-[rgba(108,184,216,0.14)] px-2.5 text-[11.5px] font-medium text-[var(--sky)] hover:bg-[rgba(108,184,216,0.22)] disabled:cursor-default disabled:opacity-45"
                >
                  <RotateCcw size={12} aria-hidden="true" />
                  <span>Reset layout</span>
                </button>
              )}
            </div>

            <div className="ml-auto flex items-center gap-1.5">
              {/* Global Deep Search */}
              <div ref={searchWrapRef} className="relative">
                <label className="flex h-7.5 w-44 items-center gap-1.5 rounded-md bg-[var(--bg-inset)] px-2 text-muted transition-all focus-within:w-56 focus-within:bg-[var(--bg-card-hover)] focus-within:shadow-[0_0_0_2px_rgba(108,184,216,0.22)]">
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
              </div>
            </div>
          </div>

          {/* Row 3: Compact Single-Line Scrollable Category Legend + Excluded Chip */}
          <div
            className="storage-scroll flex flex-nowrap items-center gap-1.5 overflow-x-auto pb-0.5"
            role="group"
            aria-label="Highlight a storage category"
          >
            {categoryKeys
              .filter((key) => (categoryBytes[key] ?? 0) > 0 || key === category)
              .map((key) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={category === key}
                  onClick={() => onCategory(category === key ? null : key)}
                  className="storage-hover-zoom flex h-6 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md bg-[var(--bg-inset)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-card-hover)] hover:text-[var(--text-primary)] aria-pressed:bg-[rgba(108,184,216,0.16)] aria-pressed:text-[var(--text-primary)] aria-pressed:shadow-[0_2px_10px_rgba(108,184,216,0.14)]"
                >
                  <span className="size-2 shrink-0 rounded-xs" style={{ backgroundColor: categories[key].accent }} aria-hidden="true" />
                  <span>{categories[key].label}</span>
                  <span className="num text-[10.5px] text-muted">{formatShare(categoryBytes[key] ?? 0, totalBytes)}</span>
                </button>
              ))}

            {excludedCount > 0 && (
              <button
                type="button"
                onClick={onClearExcluded}
                className="storage-hover-zoom ml-auto inline-flex h-6 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md bg-[rgba(232,168,76,0.14)] px-2 text-[11px] font-medium text-[var(--amber)] hover:bg-[rgba(232,168,76,0.22)]"
                title="Restore temporarily hidden folders"
              >
                <EyeOff size={11} aria-hidden="true" />
                <span>{excludedCount} hidden · Reset</span>
              </button>
            )}
          </div>
        </>
      )}

      {/* Collapsed Ancestors Popover Portal */}
      {overflowOpen && overflowPos && createPortal(
        <div
          ref={overflowMenuRef}
          role="menu"
          aria-label="Collapsed parent folders"
          className="storage-scroll fixed z-50 overflow-y-auto rounded-lg bg-[rgba(13,18,27,0.98)] p-1.5 shadow-[0_14px_36px_rgba(0,0,0,0.55)] backdrop-blur-md"
          style={{
            left: overflowPos.left,
            top: overflowPos.top,
            width: overflowPos.width,
            maxHeight: overflowPos.maxHeight,
          }}
        >
          <div className="px-2 py-1 text-[10.5px] text-[var(--text-caption)]">Parent folders</div>
          {collapsedAncestors.map((crumb) => (
            <button
              key={crumb.id}
              type="button"
              role="menuitem"
              onClick={() => {
                onNavigate(crumb.id);
                setOverflowOpen(false);
              }}
              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-card-hover)] hover:text-[var(--text-primary)]"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <Folder size={13} className="shrink-0 text-[var(--sky)]" aria-hidden="true" />
                <span className="truncate">{crumb.name}</span>
              </span>
              <span className="num shrink-0 text-[10.5px] text-muted">{formatBytes(crumb.sizeBytes)}</span>
            </button>
          ))}
        </div>,
        document.body,
      )}

      {/* Search Results Dropdown Portal (never clipped by overflow-hidden main pane) */}
      {showDropdown && dropdownPos && createPortal(
        <div
          ref={searchDropdownRef}
          className="storage-scroll fixed z-50 overflow-y-auto rounded-lg bg-[rgba(13,18,27,0.98)] p-1.5 shadow-[0_14px_36px_rgba(0,0,0,0.55)] backdrop-blur-md"
          style={{
            left: dropdownPos.left,
            top: dropdownPos.top,
            width: dropdownPos.width,
            maxHeight: dropdownPos.maxHeight,
          }}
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
        </div>,
        document.body,
      )}
    </div>
  );
}
