import { useMemo, useState } from "react";
import { MetricBar } from "../components/charts/MetricBar";
import { UPlotAreaChart, type ChartSeries } from "../components/charts/UPlotAreaChart";
import { MetricCard } from "../components/layout/MetricCard";
import { TelemetryValue } from "../components/layout/TelemetryValue";
import { useGpuList, useStaticSystemInfo } from "../stores/telemetryStore";
import { useUiStore } from "../stores/uiStore";
import { formatBinaryMb } from "../utils/format";
import { matchGpuDriver, resolveSelectedGpu } from "../utils/gpu";

const select = "status-tag cursor-pointer border-0 bg-[var(--bg-inset)] text-[var(--text-secondary)] hover:bg-[var(--bg-card-hover)]";
const gpuCharts = {
  Temperatures: { metrics: ["tempC", "hotspotTempC"], labels: ["GPU", "Hotspot"], unit: "°C" },
  VRAM: { metrics: ["vramUsedMb"], labels: ["VRAM used"], unit: "GiB", multiplier: 1 / 1024 },
  "Core clock": { metrics: ["coreClockMhz"], labels: ["Core clock"], unit: "GHz", multiplier: 0.001 },
  Power: { metrics: ["powerW"], labels: ["Power"], unit: "W" },
} as const;
type GpuChart = keyof typeof gpuCharts;

export default function GpuPage() {
  const gpus = useGpuList();
  const drivers = useStaticSystemInfo()?.drivers;
  const selectedGpuId = useUiStore((state) => state.selectedGpuId);
  const setSelectedGpuId = useUiStore((state) => state.setSelectedGpuId);
  const [chart, setChart] = useState<GpuChart>("Temperatures");

  const gpu = useMemo(() => resolveSelectedGpu(gpus, selectedGpuId), [gpus, selectedGpuId]);
  const activeGpuId = gpu?.id;

  const configuration = gpuCharts[chart];
  const utilSeries = useMemo<readonly ChartSeries[]>(
    () => (activeGpuId ? [{ metric: ["gpu", activeGpuId, "usagePct"], label: "Utilization" }] : []),
    [activeGpuId],
  );
  const metricSeries = useMemo<readonly ChartSeries[]>(
    () =>
      activeGpuId
        ? configuration.metrics.map((metric, index) => ({
            metric: ["gpu", activeGpuId, metric],
            label: configuration.labels[index],
            multiplier: "multiplier" in configuration ? configuration.multiplier : undefined,
            color: index === 0 ? "var(--emerald)" : "var(--amber)",
          }))
        : [],
    [activeGpuId, configuration],
  );

  const driver = useMemo(
    () => (gpu ? matchGpuDriver(gpu.name, drivers) : undefined),
    [gpu?.name, drivers],
  );

  if (!gpu) {
    return (
      <MetricCard title="Graphics" className="span-12">
        <p className="card-hw">No graphics telemetry available.</p>
      </MetricCard>
    );
  }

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
    <MetricCard
      title="Graphics"
      subtitle={gpu.name}
      className="span-12"
      tone={driver ? "emerald" : "sky"}
      status={
        driver ? (
          <span className="num whitespace-normal">
            Driver {driver.version} · {driver.date}
          </span>
        ) : (
          "Driver unavailable"
        )
      }
    >
      {gpus.length > 1 && (
        <div role="group" aria-label="Graphics adapter" className="mb-4 flex flex-wrap gap-2">
          {gpus.map(({ id, name }) => (
            <button
              key={id}
              type="button"
              className="filter-pill"
              aria-pressed={gpu.id === id}
              onClick={() => setSelectedGpuId(id)}
            >
              {name}
            </button>
          ))}
        </div>
      )}
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(120px,1fr))] gap-2">
        {readings.map(({ label, value, unit, digits }) => (
          <div className="mem-stat" key={label}>
            <dt className="mem-stat-lbl">{label}</dt>
            <dd className="mem-stat-val">
              <TelemetryValue value={value} unit={unit} digits={digits} unavailable={unavailable} />
            </dd>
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
            <TelemetryValue
              value={gpu.vramTotalMb > 0 ? gpu.vramTotalMb : null}
              formatter={(v) => formatBinaryMb(v, 1)}
            />
          </span>
        </div>
        <MetricBar label="VRAM used" value={gpu.vramUsedMb} max={gpu.vramTotalMb} tone="emerald" />
      </div>
      <div className="grid gap-5 md:grid-cols-2">
        <div className="min-w-0">
          <h3 className="card-title flex min-h-6 items-center">Utilization</h3>
          <UPlotAreaChart
            label={`${gpu.name} utilization history`}
            series={utilSeries}
            unit="%"
            range={[0, 100]}
            height={196}
          />
        </div>
        <div className="min-w-0">
          <div className="flex min-h-6 items-center justify-between gap-2">
            <h3 className="card-title">{chart}</h3>
            <select
              className={select}
              aria-label="GPU history metric"
              value={chart}
              onChange={(event) => setChart(event.target.value as GpuChart)}
            >
              {Object.keys(gpuCharts).map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </div>
          <UPlotAreaChart
            label={`${gpu.name} ${chart.toLowerCase()} history`}
            series={metricSeries}
            unit={configuration.unit}
            height={196}
          />
        </div>
      </div>
    </MetricCard>
  );
}
