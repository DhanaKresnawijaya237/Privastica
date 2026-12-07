import type { DriverInfo } from "../contracts/system";
import type { GpuMetrics } from "../contracts/telemetry";

const DISCRETE_NVIDIA_RE = /nvidia|geforce|rtx|gtx|quadro/i;
const DISCRETE_AMD_RE = /amd|radeon/i;
const INTEGRATED_RE = /intel|uhd|iris|microsoft basic/i;

const VENDOR_KEYWORDS: readonly (readonly string[])[] = [
  ["nvidia", "geforce", "quadro", "rtx", "gtx"],
  ["amd", "radeon", "ati"],
  ["intel", "arc", "uhd", "iris"],
];

export function pickDefaultGpu(gpus: readonly GpuMetrics[]): GpuMetrics | undefined {
  if (!gpus.length) return undefined;
  return (
    gpus.find((gpu) => DISCRETE_NVIDIA_RE.test(gpu.name))
    ?? gpus.find((gpu) => DISCRETE_AMD_RE.test(gpu.name) && !INTEGRATED_RE.test(gpu.name))
    ?? gpus.find((gpu) => !INTEGRATED_RE.test(gpu.name))
    ?? gpus[0]
  );
}

export function resolveSelectedGpu(
  gpus: readonly GpuMetrics[],
  selectedGpuId?: string | null,
): GpuMetrics | undefined {
  if (!gpus.length) return undefined;
  if (selectedGpuId) {
    const saved = gpus.find((gpu) => gpu.id === selectedGpuId);
    if (saved) return saved;
  }
  return pickDefaultGpu(gpus);
}

export function shortGpuLabel(name: string): string {
  const cleaned = name
    .replace(/\((?:r|tm|c)\)/gi, "")
    .replace(/\b(?:NVIDIA|GeForce|AMD|Intel|Laptop\s+GPU|Graphics|Series|Adapter|Controller)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  const label = cleaned || name.trim();
  return label.length > 16 ? `${label.slice(0, 15).trimEnd()}…` : label;
}

function normalizeGpuName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\((?:r|tm|c)\)/g, " ")
    .replace(/\b(?:laptop\s+gpu|mobile|series|graphics|adapter|controller|corporation|inc)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function matchGpuDriver(
  gpuName: string,
  drivers?: readonly DriverInfo[],
): DriverInfo | undefined {
  if (!drivers?.length) return undefined;
  const displayDrivers = drivers.filter((d) => d.deviceClass.toLowerCase() === "display");
  if (!displayDrivers.length) return undefined;

  const targetNorm = normalizeGpuName(gpuName);
  if (!targetNorm) return displayDrivers.length === 1 ? displayDrivers[0] : undefined;

  const exact = displayDrivers.find((d) => normalizeGpuName(d.deviceName) === targetNorm);
  if (exact) return exact;

  const substring = displayDrivers.find((d) => {
    const norm = normalizeGpuName(d.deviceName);
    return norm.length > 0 && (norm.includes(targetNorm) || targetNorm.includes(norm));
  });
  if (substring) return substring;

  const targetTokens = new Set(targetNorm.split(" ").filter((t) => t.length > 1));
  let bestDriver: DriverInfo | undefined;
  let bestScore = 0;
  for (const driver of displayDrivers) {
    const tokens = normalizeGpuName(driver.deviceName).split(" ").filter((t) => t.length > 1);
    let score = 0;
    for (const token of tokens) {
      if (targetTokens.has(token)) score++;
    }
    if (score > bestScore) {
      bestScore = score;
      bestDriver = driver;
    }
  }
  if (bestDriver && bestScore >= 2) return bestDriver;

  const gpuLower = gpuName.toLowerCase();
  for (const group of VENDOR_KEYWORDS) {
    if (group.some((kw) => gpuLower.includes(kw))) {
      const vendorMatches = displayDrivers.filter((d) => {
        const text = `${d.deviceName} ${d.provider}`.toLowerCase();
        return group.some((kw) => text.includes(kw));
      });
      if (vendorMatches.length === 1) return vendorMatches[0];
    }
  }

  return undefined;
}
