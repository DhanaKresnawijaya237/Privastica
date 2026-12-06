import { ArrowUp, ChevronRight, Search } from "lucide-react";
import type { FileCategory, StorageBreadcrumb } from "../../contracts/storage";
import { categories, categoryKeys, formatBytes, formatShare } from "./colors";

interface Props {
  trail: StorageBreadcrumb[];
  categoryBytes: Partial<Record<FileCategory, number>>;
  totalBytes: number;
  category: FileCategory | null;
  query: string;
  disabled: boolean;
  onNavigate: (id: number) => void;
  onUp: () => void;
  onCategory: (category: FileCategory | null) => void;
  onQuery: (query: string) => void;
}

export function BreadcrumbBar({ trail, categoryBytes, totalBytes, category, query, disabled,
  onNavigate, onUp, onCategory, onQuery }: Props) {
  return (
    <div className="space-y-3 border-b border-[var(--border-hairline)] px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <nav aria-label="Storage path" className="flex min-w-0 flex-1 items-start gap-2">
          <button type="button" aria-label="Up one folder" title="Up one folder"
            className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-md border border-[var(--border-hairline)] bg-[var(--bg-inset)] text-muted hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-40"
            disabled={disabled || trail.length < 2} onClick={onUp}>
            <ArrowUp size={15} aria-hidden="true" />
          </button>
          <ol className="flex min-w-0 flex-wrap items-center gap-1">
            {trail.map(({ id, name, sizeBytes }, index) => {
              const current = index === trail.length - 1;
              return (
                <li key={id} className="flex min-w-0 max-w-full items-center gap-1">
                  {index > 0 && <ChevronRight size={13} className="shrink-0 text-muted" aria-hidden="true" />}
                  <button type="button" title={name} aria-current={current ? "location" : undefined}
                    disabled={disabled || current} onClick={() => onNavigate(id)}
                    className="flex min-h-8 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-[13px] text-[var(--text-secondary)] enabled:cursor-pointer enabled:hover:bg-surface aria-current:font-medium aria-current:text-[var(--text-primary)]">
                    <span className="truncate">{name}</span>
                    <span className="num shrink-0 text-[11px] text-muted">{formatBytes(sizeBytes)}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>
        <label className="flex h-8 w-40 shrink-0 items-center gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-inset)] px-2 text-muted focus-within:border-[var(--sky)]">
          <Search size={14} className="shrink-0" aria-hidden="true" />
          <input aria-label="Filter file and folder names" placeholder="Filter names" type="search" value={query}
            onChange={(event) => onQuery(event.currentTarget.value)}
            className="min-w-0 flex-1 bg-transparent text-xs text-[var(--text-primary)] outline-none placeholder:text-muted" />
        </label>
      </div>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Highlight a storage category">
        {categoryKeys.filter((key) => (categoryBytes[key] ?? 0) > 0 || key === category).map((key) => (
          <button key={key} type="button" aria-pressed={category === key}
            onClick={() => onCategory(category === key ? null : key)}
            className="flex min-h-7 cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border-hairline)] px-2 text-xs text-[var(--text-secondary)] hover:border-[var(--border-hover)] aria-pressed:border-[var(--sky)] aria-pressed:bg-[var(--sky-fill)]">
            <span className="size-2 rounded-xs" style={{ backgroundColor: categories[key].accent }} aria-hidden="true" />
            {categories[key].label}
            <span className="num text-[11px] text-muted">{formatShare(categoryBytes[key] ?? 0, totalBytes)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
