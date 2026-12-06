import { Clock, Code2, Flame, HardDriveDownload, Sparkles, X } from "lucide-react";
import type { BloatSummary, StorageFilterPreset } from "../../contracts/storage";
import { formatBytes, formatCount } from "./colors";

interface Props {
  summary: BloatSummary | null;
  activePreset: StorageFilterPreset;
  disabled: boolean;
  onSelectPreset: (preset: StorageFilterPreset) => void;
  onSelectTopItems?: () => void;
}

export const bloatPresetLabels: Record<Exclude<StorageFilterPreset, "all">, string> = {
  dev_caches: "Dev Caches",
  temp_caches: "Temp & Caches",
  large_1gb: "Large (> 1 GB)",
  stale_6mo: "Stale (> 6 mo)",
};

const presets: {
  id: Exclude<StorageFilterPreset, "all">;
  key: keyof BloatSummary;
  label: string;
  hint: string;
  accent: string;
  Icon: typeof Code2;
}[] = [
  {
    id: "dev_caches",
    key: "devCaches",
    label: "Dev Caches",
    hint: "node_modules, target, .venv, build caches",
    accent: "#aea1d9",
    Icon: Code2,
  },
  {
    id: "temp_caches",
    key: "tempCaches",
    label: "Temp & Caches",
    hint: "Temp folders, shader caches, .tmp & .dmp files",
    accent: "#d1b177",
    Icon: Flame,
  },
  {
    id: "large_1gb",
    key: "largeFiles",
    label: "Large (> 1 GB)",
    hint: "Individual files larger than 1 GB",
    accent: "#8bb5d7",
    Icon: HardDriveDownload,
  },
  {
    id: "stale_6mo",
    key: "staleFiles",
    label: "Stale (> 6 mo)",
    hint: "Large files (> 50 MB) untouched for over 6 months",
    accent: "#e8a84c",
    Icon: Clock,
  },
];

export function BloatRadarStrip({ summary, activePreset, disabled, onSelectPreset, onSelectTopItems }: Props) {
  if (!summary) return null;

  const hasAny = presets.some(({ key }) => summary[key].totalBytes > 0);
  if (!hasAny && activePreset === "all") return null;

  return (
    <div
      className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-hairline)] bg-[rgba(12,17,26,0.55)] px-3 py-1.5"
      role="region"
      aria-label="Smart bloat radar"
    >
      <span className="mr-1 inline-flex items-center gap-1 text-[11px] font-medium tracking-wide text-[var(--text-caption)] uppercase">
        <Sparkles size={12} className="text-[var(--sky)]" aria-hidden="true" />
        Bloat Radar
      </span>

      {presets.map(({ id, key, label, hint, accent, Icon }) => {
        const bucket = summary[key];
        const active = activePreset === id;
        const empty = bucket.totalBytes === 0 && !active;

        return (
          <button
            key={id}
            type="button"
            disabled={disabled || empty}
            aria-pressed={active}
            title={`Drive-wide · ${hint} (${formatCount.format(bucket.itemCount)} items)`}
            onClick={() => onSelectPreset(active ? "all" : id)}
            className="flex h-6.5 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-inset)] px-2.5 text-[11.5px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-hover)] hover:text-[var(--text-primary)] aria-pressed:border-[var(--sky)] aria-pressed:bg-[var(--sky-fill)] aria-pressed:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-35"
          >
            <Icon size={12} style={{ color: accent }} aria-hidden="true" />
            <span>{label}</span>
            <span className="num text-[11px]" style={{ color: active ? "#f1f5f9" : accent }}>
              {formatBytes(bucket.totalBytes)}
            </span>
          </button>
        );
      })}

      {activePreset !== "all" && (
        <div className="ml-auto flex items-center gap-1.5">
          {onSelectTopItems && (
            <button
              type="button"
              disabled={disabled}
              onClick={onSelectTopItems}
              className="h-6.5 cursor-pointer rounded-md border border-[var(--border-hover)] bg-[var(--bg-card-hover)] px-2 text-[11px] font-medium text-[var(--sky)] hover:border-[var(--sky)] disabled:opacity-45"
            >
              Select visible for cleanup
            </button>
          )}
          <button
            type="button"
            disabled={disabled}
            onClick={() => onSelectPreset("all")}
            className="inline-flex h-6.5 cursor-pointer items-center gap-1 rounded-md border border-[var(--border-hairline)] px-2 text-[11px] text-muted hover:border-[var(--border-hover)] hover:text-[var(--text-primary)]"
          >
            <X size={11} aria-hidden="true" />
            Clear
          </button>
        </div>
      )}
    </div>
  );
}
