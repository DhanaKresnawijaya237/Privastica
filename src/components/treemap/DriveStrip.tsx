import { ChevronDown, ChevronUp, HardDrive, History, RefreshCw, ScanLine, Square, Zap } from "lucide-react";
import type { CachedDriveSummary, StorageScanEvent } from "../../contracts/storage";
import type { DriveInfo } from "../../contracts/system";
import { useMock } from "../../services/ipc";
import type { DriveScanSummary, ScanStatus } from "../../stores/storageStore";
import { useDiskTelemetry } from "../../stores/telemetryStore";
import { formatBytes, formatCount, formatDuration } from "./colors";

const smartDotColor: Record<DriveInfo["smartStatus"], string> = {
  Healthy: "var(--emerald)",
  Warning: "var(--amber)",
  Critical: "var(--rose)",
  Unknown: "var(--sky)",
};

const smartTagClass: Record<DriveInfo["smartStatus"], string> = {
  Healthy: "status-emerald",
  Warning: "status-amber",
  Critical: "status-rose",
  Unknown: "status-sky",
};

function formatSavedAge(scannedAtUnix?: number): string | null {
  if (!scannedAtUnix || scannedAtUnix <= 0) return null;
  const elapsedSec = Math.max(0, Math.floor(Date.now() / 1000) - scannedAtUnix);
  if (elapsedSec < 60) return "Saved · just now";
  const mins = Math.floor(elapsedSec / 60);
  if (mins < 60) return `Saved · ${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `Saved · ${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `Saved · ${days}d ago`;
}

function lookupCached(
  cachedDrives: Record<string, CachedDriveSummary>,
  mountPoint: string,
): CachedDriveSummary | undefined {
  if (cachedDrives[mountPoint]) return cachedDrives[mountPoint];
  const match = mountPoint.trim().match(/^([a-zA-Z])/);
  return match ? cachedDrives[`${match[1].toUpperCase()}:\\`] : undefined;
}

function scanBadge(summary?: DriveScanSummary, cached?: CachedDriveSummary) {
  const source = summary ?? cached;
  if (!source) return null;
  if (source.method === "usn") {
    return { label: `USN · ${formatDuration(source.durationMs)}`, tone: "status-emerald" };
  }
  if (source.method === "mft") {
    return { label: `MFT · ${formatDuration(source.durationMs)}`, tone: "status-sky" };
  }
  return { label: `Walk · ${formatDuration(source.durationMs)}`, tone: "status-amber" };
}

interface Props {
  drives: DriveInfo[];
  selectedDrive: string | null;
  scannedDrives: Record<string, DriveScanSummary>;
  cachedDrives?: Record<string, CachedDriveSummary>;
  activeScanDrive: string | null;
  scanStatus: ScanStatus;
  scanProgress: Extract<StorageScanEvent, { type: "progress" }> | null;
  scannedBytes?: number;
  compact: boolean;
  busy: boolean;
  onToggleCompact: () => void;
  onSelect: (drive: string) => void;
  onScan: (forceFull?: boolean) => void;
  onCancel: () => void;
}

export function DriveStrip({
  drives,
  selectedDrive,
  scannedDrives,
  cachedDrives = {},
  activeScanDrive,
  scanStatus,
  scanProgress,
  scannedBytes,
  compact,
  busy,
  onToggleCompact,
  onSelect,
  onScan,
  onCancel,
}: Props) {
  const disks = useDiskTelemetry();
  const validDrives = drives.filter((drive) => Boolean(drive.mountPoint?.trim()) && drive.totalBytes > 0);
  const isScanning = scanStatus === "scanning" || Boolean(activeScanDrive);
  const selectedSummary = selectedDrive ? scannedDrives[selectedDrive] : undefined;
  const selectedCached = selectedDrive ? lookupCached(cachedDrives, selectedDrive) : undefined;
  const savedAtUnix = selectedSummary?.scannedAtUnix ?? selectedCached?.scannedAtUnix;
  const savedAgeLabel = selectedSummary ? formatSavedAge(savedAtUnix) : null;

  const findDisk = (drive: DriveInfo) =>
    disks.find(({ id, mountPoints }) => id === drive.id && mountPoints.includes(drive.mountPoint))
    ?? disks.find(({ mountPoints }) => mountPoints.includes(drive.mountPoint))
    ?? disks.find(({ id }) => id === drive.id);

  return (
    <section aria-label="Drives" className="shrink-0 space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        {compact ? (
          <div className="storage-scroll flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-0.5" role="group" aria-label="Select drive">
            {validDrives.map((drive) => {
              const disk = findDisk(drive);
              const selected = drive.mountPoint === selectedDrive;
              const summary = scannedDrives[drive.mountPoint];
              const cached = lookupCached(cachedDrives, drive.mountPoint);
              const badge = scanBadge(summary, cached);
              const used = selected && useMock && scannedBytes !== undefined ? scannedBytes : drive.totalBytes - drive.freeBytes;
              const free = Math.max(0, drive.totalBytes - used);
              const pct = drive.totalBytes > 0 ? Math.min(100, Math.max(0, (used / drive.totalBytes) * 100)) : 0;
              const rwLabel = disk
                ? `${((disk.readBytesPerSec + disk.writeBytesPerSec) / 1_000_000).toFixed(0)} MB/s`
                : null;

              return (
                <button
                  key={drive.mountPoint || drive.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onSelect(drive.mountPoint)}
                  title={`${drive.model} (${drive.fileSystem}) · ${formatBytes(used)} / ${formatBytes(drive.totalBytes)} used`}
                  className="storage-hover-zoom flex h-10 shrink-0 cursor-pointer items-center gap-2.5 rounded-lg bg-[var(--bg-card)] px-2.5 text-left shadow-[0_4px_14px_rgba(0,0,0,0.2)] hover:bg-[var(--bg-card-hover)] aria-pressed:bg-[rgba(108,184,216,0.14)] aria-pressed:shadow-[0_6px_18px_rgba(108,184,216,0.14)]"
                >
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: smartDotColor[drive.smartStatus] }}
                    title={`SMART: ${drive.smartStatus}`}
                  />
                  <span className="num shrink-0 text-[13px] font-semibold text-[var(--text-primary)]">{drive.mountPoint}</span>
                  <span className="flex min-w-[96px] flex-col gap-1">
                    <span className="bar-track block h-1"><span className="bar-fill bar-sky block" style={{ width: `${pct}%` }} /></span>
                    <span className="num whitespace-nowrap text-[10.5px] leading-none text-[var(--emerald)]">{formatBytes(free)} free</span>
                  </span>
                  {rwLabel && (
                    <span className="num hidden shrink-0 whitespace-nowrap text-[11px] text-muted xl:inline">{rwLabel}</span>
                  )}
                  {disk?.tempC != null && (
                    <span className="num hidden shrink-0 whitespace-nowrap text-[11px] text-muted 2xl:inline">{Math.round(disk.tempC)}°C</span>
                  )}
                  {activeScanDrive === drive.mountPoint ? (
                    <span className="status-tag status-sky shrink-0 text-[10.5px]">Scanning…</span>
                  ) : badge ? (
                    <span className={`status-tag ${badge.tone} shrink-0 text-[10.5px]`} title={summary?.fallbackReason}>
                      {badge.label}
                    </span>
                  ) : (
                    <span className="shrink-0 whitespace-nowrap text-[10.5px] text-[var(--text-caption)]">Not scanned</span>
                  )}
                </button>
              );
            })}
          </div>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">Drives</h2>
            <span className="text-xs text-muted">Select a volume to analyze space usage</span>
          </div>
        )}

        <div className="flex shrink-0 items-center gap-1.5">
          {isScanning ? (
            <button
              type="button"
              onClick={onCancel}
              className="storage-hover-zoom flex h-8 cursor-pointer items-center gap-1.5 rounded-md bg-[rgba(228,99,116,0.16)] px-2.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[rgba(228,99,116,0.26)]"
            >
              <Square size={12} aria-hidden="true" /> Cancel scan
            </button>
          ) : (
            <>
              {savedAgeLabel && (
                <span
                  className="status-tag hidden shrink-0 items-center gap-1 bg-[var(--bg-inset)] text-[10.5px] text-muted md:inline-flex"
                  title={savedAtUnix ? `Last scanned ${new Date(savedAtUnix * 1000).toLocaleString()}` : undefined}
                >
                  <History size={11} aria-hidden="true" />
                  <span className="num">{savedAgeLabel}</span>
                </span>
              )}
              <button
                type="button"
                disabled={!selectedDrive || busy}
                onClick={() => onScan(false)}
                title={selectedSummary ? "Fast incremental sync (USN journal when available)" : "Scan selected drive"}
                className="storage-hover-zoom flex h-8 cursor-pointer items-center gap-1.5 rounded-md bg-[rgba(108,184,216,0.16)] px-2.5 text-xs font-medium text-[var(--text-primary)] shadow-[0_4px_14px_rgba(108,184,216,0.12)] hover:bg-[rgba(108,184,216,0.24)] disabled:cursor-default disabled:opacity-45"
              >
                {selectedSummary ? <Zap size={13} aria-hidden="true" /> : <ScanLine size={13} aria-hidden="true" />}
                {selectedSummary ? "Fast sync" : "Scan drive"}
              </button>
              {selectedSummary && (
                <button
                  type="button"
                  disabled={!selectedDrive || busy}
                  onClick={() => onScan(true)}
                  title="Force a full drive rescan"
                  className="storage-hover-zoom flex h-8 cursor-pointer items-center gap-1.5 rounded-md bg-[var(--bg-inset)] px-2.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-card-hover)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-45"
                >
                  <RefreshCw size={12} aria-hidden="true" />
                  <span className="hidden sm:inline">Full rescan</span>
                </button>
              )}
            </>
          )}
          {validDrives.length > 0 && (
            <button
              type="button"
              onClick={onToggleCompact}
              aria-expanded={!compact}
              title={compact ? "Expand drive cards" : "Collapse drive strip"}
              className="grid size-8 cursor-pointer place-items-center rounded-md bg-[var(--bg-inset)] text-muted transition-colors hover:bg-[var(--bg-card-hover)] hover:text-[var(--text-primary)]"
            >
              {compact ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronUp size={14} aria-hidden="true" />}
            </button>
          )}
        </div>
      </div>

      {!compact && validDrives.length > 0 && (
        <div className="storage-scroll flex gap-2.5 overflow-x-auto pb-1" role="group" aria-label="Select drive">
          {validDrives.map((drive) => {
            const disk = findDisk(drive);
            const selected = drive.mountPoint === selectedDrive;
            const summary = scannedDrives[drive.mountPoint];
            const cached = lookupCached(cachedDrives, drive.mountPoint);
            const badge = scanBadge(summary, cached);
            const used = selected && useMock && scannedBytes !== undefined ? scannedBytes : drive.totalBytes - drive.freeBytes;
            const free = Math.max(0, drive.totalBytes - used);
            const pct = drive.totalBytes > 0 ? Math.min(100, Math.max(0, (used / drive.totalBytes) * 100)) : 0;

            return (
              <button
                key={drive.mountPoint || drive.id}
                type="button"
                aria-pressed={selected}
                onClick={() => onSelect(drive.mountPoint)}
                className="storage-hover-zoom w-[min(100%,330px)] shrink-0 cursor-pointer rounded-[var(--radius-card)] bg-[var(--bg-card)] p-3 text-left shadow-[0_6px_20px_rgba(0,0,0,0.24)] hover:bg-[var(--bg-card-hover)] aria-pressed:bg-[rgba(108,184,216,0.14)] aria-pressed:shadow-[0_6px_22px_rgba(108,184,216,0.15)]"
              >
                <span className="mb-2.5 flex items-start gap-2.5">
                  <span className="grid size-8 shrink-0 place-items-center rounded-md bg-[var(--bg-inset)] text-[var(--sky)]">
                    <HardDrive size={16} aria-hidden="true" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <span className="num text-sm font-semibold">{drive.mountPoint}</span>
                      <span className="status-tag text-[10.5px] text-muted">{drive.fileSystem}</span>
                      {badge && <span className={`status-tag ${badge.tone} text-[10.5px]`}>{badge.label}</span>}
                    </span>
                    <span className="block truncate text-xs text-muted">{drive.model}</span>
                  </span>
                  <span
                    className={`status-tag ${smartTagClass[drive.smartStatus]} text-[10.5px]`}
                    title={drive.smartHealthPct === null ? undefined : `SMART health ${drive.smartHealthPct}%`}
                  >
                    {drive.smartStatus}
                  </span>
                </span>
                <span className="bar-track block" aria-hidden="true">
                  <span className="bar-fill bar-sky block" style={{ width: `${pct}%` }} />
                </span>
                <span className="mt-1.5 flex flex-wrap justify-between gap-x-2 text-[11px] text-muted">
                  <span className="num">{formatBytes(used)} / {formatBytes(drive.totalBytes)}</span>
                  <span className="num text-[var(--emerald)]">{formatBytes(free)} free</span>
                </span>
                <span className="mt-2.5 grid grid-cols-3 gap-1.5 rounded-md bg-[var(--bg-inset)] px-2 py-1.5">
                  <span className="text-[10.5px] text-muted">
                    Read
                    <span className="num block text-[11.5px] text-[var(--text-secondary)]">
                      {disk ? `${(disk.readBytesPerSec / 1_000_000).toFixed(1)} MB/s` : "—"}
                    </span>
                  </span>
                  <span className="text-[10.5px] text-muted">
                    Write
                    <span className="num block text-[11.5px] text-[var(--text-secondary)]">
                      {disk ? `${(disk.writeBytesPerSec / 1_000_000).toFixed(1)} MB/s` : "—"}
                    </span>
                  </span>
                  <span className="text-[10.5px] text-muted">
                    Temp
                    <span className="num block text-[11.5px] text-[var(--text-secondary)]">
                      {disk?.tempC == null ? "—" : `${disk.tempC.toFixed(1)} °C`}
                    </span>
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      )}

      {isScanning && (
        <div className="flex items-center gap-3 rounded-md bg-[var(--bg-card)] px-3 py-1.5 text-xs shadow-[0_4px_14px_rgba(0,0,0,0.2)]" role="status">
          <span className="font-medium text-[var(--text-primary)]">
            Scanning {activeScanDrive ?? selectedDrive}…
          </span>
          {scanProgress?.method && (
            <span className="status-tag status-sky text-[10.5px]">
              {scanProgress.method === "mft" ? "MFT Instant" : scanProgress.method === "usn" ? "USN Delta" : "Standard Walk"}
            </span>
          )}
          {scanProgress && (
            <span className="num text-muted">
              {formatCount.format(scanProgress.scannedFiles)} files · {formatBytes(scanProgress.scannedBytes)}
            </span>
          )}
          <progress className="ml-auto block h-1.5 w-36 accent-[var(--sky)]" aria-label="Drive scan progress" />
        </div>
      )}
    </section>
  );
}
