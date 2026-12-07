import { useMemo, useState } from "react";
import { MetricBar } from "../components/charts/MetricBar";
import { UPlotAreaChart, type ChartSeries } from "../components/charts/UPlotAreaChart";
import { MetricCard } from "../components/layout/MetricCard";
import { TelemetryValue } from "../components/layout/TelemetryValue";
import type { DriverInfo } from "../contracts/system";
import { useCpuTelemetry, useGpuList, useStaticSystemInfo } from "../stores/telemetryStore";
import { formatBinaryMb, formatClock, formatCount, formatPower, formatTemp } from "../utils/format";

const pill = "status-tag cursor-pointer border-0 transition-colors hover:bg-[var(--bg-card-hover)] hover:text-[var(--text-primary)] aria-pressed:bg-[rgba(108,184,216,0.14)] aria-pressed:text-[var(--text-primary)]";
const select = "status-tag cursor-pointer border-0 bg-[var(--bg-inset)] text-[var(--text-secondary)] hover:bg-[var(--bg-card-hover)]";
const utilization: readonly ChartSeries[] = [{ metric: "cpuUsagePct", label: "Utilization" }];
const cpuCharts = {
  "Package temperature": { metric: "cpuTempC", unit: "°C", color: "var(--emerald)" },
  Clock: { metric: "cpuClockMhz", unit: "GHz", multiplier: 0.001, color: "var(--sky)" },
  "Package power": { metric: "cpuPowerW", unit: "W", color: "var(--amber)" },
} as const;
type CpuChart = keyof typeof cpuCharts;
const gpuCharts = {
  Temperatures: { metrics: ["tempC", "hotspotTempC"], labels: ["GPU", "Hotspot"], unit: "°C" },
  VRAM: { metrics: ["vramUsedMb"], labels: ["VRAM used"], unit: "GiB", multiplier: 1 / 1024 },
  "Core clock": { metrics: ["coreClockMhz"], labels: ["Core clock"], unit: "GHz", multiplier: 0.001 },
  Power: { metrics: ["powerW"], labels: ["Power"], unit: "W" },
} as const;
type GpuChart = keyof typeof gpuCharts;

const VENDOR_KEYWORDS: readonly (readonly string[])[] = [
  ["nvidia", "geforce", "quadro", "rtx", "gtx"],
  ["amd", "radeon", "ati"],
  ["intel", "arc", "uhd", "iris"],
];

function normalizeGpuName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\((?:r|tm|c)\)/g, " ")
    .replace(/\b(?:laptop\s+gpu|mobile|series|graphics|adapter|controller|corporation|inc)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function matchGpuDriver(gpuName: string, drivers?: readonly DriverInfo[]): DriverInfo | undefined {
  if (!drivers?.length) return undefined;
  const displayDrivers = drivers.filter((d) => d.deviceClass.toLowerCase() === "display");
  if (!displayDrivers.length) return undefined;

  const targetNorm = normalizeGpuName(gpuName);
  if (!targetNorm) return displayDrivers.length === 1 ? displayDrivers[0] : undefined;

  // 1. Exact normalized match
  const exact = displayDrivers.find((d) => normalizeGpuName(d.deviceName) === targetNorm);
  if (exact) return exact;

  // 2. Substring match on normalized names
  const substring = displayDrivers.find((d) => {
    const norm = normalizeGpuName(d.deviceName);
    return norm.length > 0 && (norm.includes(targetNorm) || targetNorm.includes(norm));
  });
  if (substring) return substring;

  // 3. Token overlap (pick best match with >= 2 shared tokens)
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

  // 4. Fallback to vendor match if exactly one display driver matches that vendor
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

function CpuSection() {
  const cpu = useCpuTelemetry();
  const system = useStaticSystemInfo();
  const [chart, setChart] = useState<CpuChart>("Package temperature");
  const { unit, ...line } = cpuCharts[chart];
  const secondarySeries = useMemo<readonly ChartSeries[]>(
    () => [{ ...line, label: chart }],
    [chart],
  );
  const sensorUnavailable = system?.capabilities.lhmConnected
    ? "The CPU package sensor did not report a reading."
    : "CPU package readings require access to the hardware sensors through LibreHardwareMonitor.";

  return (
    <>
      <MetricCard title="CPU" subtitle={system?.cpuModel ?? "Waiting for system information"} className="span-7"
        value={<TelemetryValue value={cpu?.totalUsagePct} unit="%" />} secondary={
          <>
            <div className="metric-sub"><span className="metric-sub-val"><TelemetryValue value={cpu?.clockMhz} formatter={(v) => formatClock(v, 2)} /></span><span className="metric-sub-lbl">Clock</span></div>
            <div className="metric-sub"><span className="metric-sub-val"><TelemetryValue value={cpu?.packageTempC} formatter={(v) => formatTemp(v, 1)} unavailable={sensorUnavailable} /></span><span className="metric-sub-lbl">Package</span></div>
            <div className="metric-sub"><span className="metric-sub-val"><TelemetryValue value={cpu?.packagePowerW} formatter={(v) => formatPower(v, 1)} unavailable={sensorUnavailable} /></span><span className="metric-sub-lbl">Power</span></div>
          </>
        }>
        <h3 className="card-title">Utilization</h3>
        <UPlotAreaChart label="CPU utilization history" series={utilization} unit="%" range={[0, 100]} height={148} />
        <div className="mt-4 flex items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-3">
          <h3 className="card-title">{chart}</h3>
          <select className={select} aria-label="CPU history metric" value={chart} onChange={(event) => setChart(event.target.value as CpuChart)}>
            {Object.keys(cpuCharts).map((name) => <option key={name}>{name}</option>)}
          </select>
        </div>
        <UPlotAreaChart label={`CPU ${chart.toLowerCase()} history`} unit={unit} series={secondarySeries} height={148} />
      </MetricCard>

      <MetricCard title="Core utilization" subtitle="Individual readings reported by the CPU"
        status={cpu?.coreUsagesPct.length ? <span className="num">{formatCount(cpu.coreUsagesPct.length)} readings</span> : undefined} className="span-5">
        {cpu?.coreUsagesPct.length ? (
          <ul aria-label="Per-core CPU utilization" className="grid grid-cols-[repeat(auto-fit,minmax(76px,1fr))] gap-2">
            {cpu.coreUsagesPct.map((usage, index) => {
              const background = usage >= 90 ? "var(--rose)" : usage >= 75 ? "var(--amber)" : "var(--sky)";
              return (
                <li key={index} className="rounded-[var(--radius-sm)] px-2 py-2"
                  style={{ background: `color-mix(in srgb, ${background} ${Math.max(6, usage * 0.38)}%, var(--bg-inset))` }}>
                  <span className="card-hw block">Core <span className="num">{index + 1}</span></span>
                  <TelemetryValue value={usage} unit="%" />
                </li>
              );
            })}
          </ul>
        ) : <p className="card-hw">No per-core readings available.</p>}
      </MetricCard>
    </>
  );
}

function GpuSection() {
  const gpus = useGpuList();
  const drivers = useStaticSystemInfo()?.drivers;
  const [gpuId, setGpuId] = useState("");
  const [chart, setChart] = useState<GpuChart>("Temperatures");
  const gpu = gpus.find(({ id }) => id === gpuId) ?? gpus[0];
  const activeGpuId = gpu?.id;

  const configuration = gpuCharts[chart];
  const utilSeries = useMemo<readonly ChartSeries[]>(
    () => (activeGpuId ? [{ metric: ["gpu", activeGpuId, "usagePct"], label: "Utilization" }] : []),
    [activeGpuId],
  );
  const metricSeries = useMemo<readonly ChartSeries[]>(
    () => (activeGpuId ? configuration.metrics.map((metric, index) => ({
      metric: ["gpu", activeGpuId, metric],
      label: configuration.labels[index],
      multiplier: "multiplier" in configuration ? configuration.multiplier : undefined,
      color: index === 0 ? "var(--emerald)" : "var(--amber)",
    })) : []),
    [activeGpuId, configuration],
  );

  const driver = useMemo(
    () => (gpu ? matchGpuDriver(gpu.name, drivers) : undefined),
    [gpu?.name, drivers],
  );

  if (!gpu) return <MetricCard title="Graphics" className="span-12"><p className="card-hw">No graphics telemetry available.</p></MetricCard>;

  const readings = [
    { label: "Utilization", value: gpu.usagePct, unit: "%" },
    { label: "GPU temperature", value: gpu.tempC, unit: "°C" },
    { label: "Hotspot", value: gpu.hotspotTempC, unit: "°C" },
    { label: "Board power", value: gpu.powerW, unit: "W" },
    { label: "Core clock", value: gpu.coreClockMhz, unit: "MHz", digits: 0 },
    { label: "Memory clock", value: gpu.memClockMhz, unit: "MHz", digits: 0 },
    { label: "Fan speed", value: gpu.fanRpm, unit: "RPM", digits: 0 },
    { label: "Fan duty", value: gpu.fanPct, unit: "%" },
  ];
  const unavailable = "This adapter did not report this sensor.";

  return (
    <MetricCard title="Graphics" subtitle={gpu.name} className="span-12"
      tone={driver ? "emerald" : "sky"} status={driver ? <span className="num whitespace-normal">Driver {driver.version} · {driver.date}</span> : "Driver unavailable"}>
      {gpus.length > 1 && (
        <div role="group" aria-label="Graphics adapter" className="mb-4 flex flex-wrap gap-2">
          {gpus.map(({ id, name }) => (
            <button key={id} type="button" className={pill} aria-pressed={gpu.id === id} onClick={() => setGpuId(id)}>{name}</button>
          ))}
        </div>
      )}
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(120px,1fr))] gap-2">
        {readings.map(({ label, value, unit, digits }) => (
          <div className="mem-stat" key={label}>
            <dt className="mem-stat-lbl">{label}</dt>
            <dd className="mem-stat-val"><TelemetryValue value={value} unit={unit} digits={digits} unavailable={unavailable} /></dd>
            {label === "Fan duty" && <MetricBar label="Fan duty" value={value} className="mt-2" />}
          </div>
        ))}
      </dl>
      <div className="gpu-unit my-4">
        <div className="gpu-unit-top">
          <span className="gpu-name">VRAM</span>
          <span className="gpu-val num">
            <TelemetryValue value={gpu.vramUsedMb} formatter={(v) => formatBinaryMb(v, 1)} />
            {" / "}
            <TelemetryValue value={gpu.vramTotalMb > 0 ? gpu.vramTotalMb : null} formatter={(v) => formatBinaryMb(v, 1)} />
          </span>
        </div>
        <MetricBar label="VRAM used" value={gpu.vramUsedMb} max={gpu.vramTotalMb} tone="emerald" />
      </div>
      <div className="grid gap-5 md:grid-cols-2">
        <div className="min-w-0">
          <h3 className="card-title flex min-h-6 items-center">Utilization</h3>
          <UPlotAreaChart label={`${gpu.name} utilization history`} series={utilSeries}
            unit="%" range={[0, 100]} height={178} />
        </div>
        <div className="min-w-0">
          <div className="flex min-h-6 items-center justify-between gap-2">
            <h3 className="card-title">{chart}</h3>
            <select className={select} aria-label="GPU history metric" value={chart} onChange={(event) => setChart(event.target.value as GpuChart)}>
              {Object.keys(gpuCharts).map((name) => <option key={name}>{name}</option>)}
            </select>
          </div>
          <UPlotAreaChart label={`${gpu.name} ${chart.toLowerCase()} history`} series={metricSeries} unit={configuration.unit} height={178} />
        </div>
      </div>
    </MetricCard>
  );
}

export default function CpuGpuPage() {
  return <><CpuSection /><GpuSection /></>;
}
