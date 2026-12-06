const countFormatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });

const BINARY_UNITS = ["B", "KiB", "MiB", "GiB", "TiB"] as const;
const STORAGE_UNITS = ["B", "KB", "MB", "GB", "TB", "PB"] as const;
const BITRATE_UNITS = ["bps", "Kbps", "Mbps", "Gbps"] as const;
const BYTERATE_UNITS = ["B/s", "KB/s", "MB/s", "GB/s"] as const;

export const DASH = "—";

function isValid(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value);
}

/**
 * Format memory/VRAM capacities using binary (1024) units (KiB / MiB / GiB / TiB).
 */
export function formatBinaryBytes(bytes: number | null | undefined, digits = 1): string {
  if (!isValid(bytes)) return DASH;
  const abs = Math.abs(bytes);
  let unitIndex = 0;
  let scaled = bytes;
  while (Math.abs(scaled) >= 1024 && unitIndex < BINARY_UNITS.length - 1) {
    scaled /= 1024;
    unitIndex++;
  }
  const precision = unitIndex === 0 ? 0 : abs < 1024 * 1024 ? Math.min(digits, 1) : digits;
  return `${scaled.toFixed(precision)} ${BINARY_UNITS[unitIndex]}`;
}

/**
 * Format MiB values (RAM / VRAM) cleanly as MiB or GiB (binary 1024).
 */
export function formatBinaryMb(mb: number | null | undefined, digits = 1): string {
  if (!isValid(mb)) return DASH;
  if (Math.abs(mb) < 1024) return `${mb.toFixed(0)} MiB`;
  return formatBinaryBytes(mb * 1024 * 1024, digits);
}

/**
 * Format disk/storage capacities using decimal (1000) units (KB / MB / GB / TB).
 */
export function formatStorageBytes(bytes: number | null | undefined, digits?: number): string {
  if (!isValid(bytes)) return DASH;
  let unitIndex = 0;
  let scaled = bytes;
  while (Math.abs(scaled) >= 1000 && unitIndex < STORAGE_UNITS.length - 1) {
    scaled /= 1000;
    unitIndex++;
  }
  const precision = digits ?? (unitIndex === 0 ? 0 : unitIndex >= 4 ? 2 : 1);
  return `${scaled.toFixed(precision)} ${STORAGE_UNITS[unitIndex]}`;
}

/**
 * Format network throughput from bytes/sec into auto-scaled bits/sec (bps / Kbps / Mbps / Gbps).
 */
export function formatBitrate(bytesPerSec: number | null | undefined, digits = 1): string {
  if (!isValid(bytesPerSec)) return DASH;
  let unitIndex = 0;
  let scaled = bytesPerSec * 8;
  while (Math.abs(scaled) >= 1000 && unitIndex < BITRATE_UNITS.length - 1) {
    scaled /= 1000;
    unitIndex++;
  }
  const precision = unitIndex === 0 ? 0 : unitIndex >= 3 ? Math.max(digits, 2) : digits;
  return `${scaled.toFixed(precision)} ${BITRATE_UNITS[unitIndex]}`;
}

/**
 * Format throughput from bytes/sec into auto-scaled bytes/sec (B/s / KB/s / MB/s / GB/s).
 */
export function formatByteRate(bytesPerSec: number | null | undefined, digits = 1): string {
  if (!isValid(bytesPerSec)) return DASH;
  let unitIndex = 0;
  let scaled = bytesPerSec;
  while (Math.abs(scaled) >= 1000 && unitIndex < BYTERATE_UNITS.length - 1) {
    scaled /= 1000;
    unitIndex++;
  }
  const precision = unitIndex === 0 ? 0 : digits;
  return `${scaled.toFixed(precision)} ${BYTERATE_UNITS[unitIndex]}`;
}

export function formatTemp(celsius: number | null | undefined, digits = 1): string {
  if (!isValid(celsius)) return DASH;
  return `${celsius.toFixed(digits)} °C`;
}

export function formatPower(watts: number | null | undefined, digits = 1): string {
  if (!isValid(watts)) return DASH;
  return `${watts.toFixed(digits)} W`;
}

export function formatClock(mhz: number | null | undefined, digits = 2): string {
  if (!isValid(mhz)) return DASH;
  if (Math.abs(mhz) >= 1000) return `${(mhz / 1000).toFixed(digits)} GHz`;
  return `${mhz.toFixed(0)} MHz`;
}

export function formatPercent(pct: number | null | undefined, digits = 1): string {
  if (!isValid(pct)) return DASH;
  return `${pct.toFixed(digits)}%`;
}

export function formatCount(count: number | null | undefined): string {
  if (!isValid(count)) return DASH;
  return countFormatter.format(Math.round(count));
}
