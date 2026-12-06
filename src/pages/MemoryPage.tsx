import { UPlotAreaChart, type ChartSeries } from "../components/charts/UPlotAreaChart";
import { MetricCard } from "../components/layout/MetricCard";
import { TelemetryValue } from "../components/layout/TelemetryValue";
import type { MemoryMetrics } from "../contracts/telemetry";
import { memoryUsedPct, useMemoryTelemetry, useStaticSystemInfo } from "../stores/telemetryStore";
import { formatBinaryMb, formatCount } from "../utils/format";

const memorySeries: readonly ChartSeries[] = [{ metric: "memoryUsedPct", label: "Physical memory in use" }];

export function MemoryAllocation({ memory, compact = false }: { memory: MemoryMetrics; compact?: boolean }) {
  const total = memory.totalMb;
  const used = Math.max(0, Math.min(total, memory.usedMb));
  const available = Math.max(0, Math.min(total - used, memory.availableMb));
  // Cached pages are reclaimable and already included in available memory.
  const cached = Math.max(0, Math.min(available, memory.cachedMb));
  const free = available - cached;
  const categories = [
    { label: "In use", value: used, color: "var(--sky)" },
    { label: "Cached", value: cached, color: "var(--emerald)" },
    { label: compact ? "Free" : "Available (uncached)", value: free, color: "var(--track)" },
  ];

  if (total <= 0) return <p className="card-hw">Physical memory allocation unavailable.</p>;

  return (
    <>
      <div className="mem-bar-wrap" aria-hidden="true">
        <div className="mem-segments">
          <span className="mem-seg-active" style={{ width: `${memoryUsedPct(used, total)}%` }} />
          <span className="mem-seg-cache" style={{ width: `${memoryUsedPct(cached, total)}%` }} />
        </div>
      </div>
      <dl className="mem-legend" aria-label="Physical memory allocation">
        {categories.map(({ label, value, color }) => (
          <div className="mem-stat" key={label}>
            <dt className="mem-stat-lbl"><span className="swatch" style={{ background: color }} />{label}</dt>
            <dd className="mem-stat-val"><TelemetryValue value={value} formatter={(v) => formatBinaryMb(v, 1)} /></dd>
          </div>
        ))}
      </dl>
    </>
  );
}

function MemoryOverview() {
  const memory = useMemoryTelemetry();
  return (
    <MetricCard title="Physical memory" className="span-12"
      value={<><TelemetryValue value={memory && memory.usedMb / 1024} />{memory && <span className="metric-unit">/ <TelemetryValue value={memory.totalMb} formatter={(v) => formatBinaryMb(v, 1)} /></span>}</>}
      status={memory ? <TelemetryValue value={memoryUsedPct(memory.usedMb, memory.totalMb)} unit="%" /> : undefined}>
      {memory ? (
        <div className="grid gap-6 md:grid-cols-2">
          <div className="min-w-0">
            <MemoryAllocation memory={memory} />
            <p className="card-hw mt-3">Cached memory is included in the total available.</p>
          </div>
          <dl className="grid grid-cols-2 gap-2 self-end sm:grid-cols-3">
            <div className="mem-stat"><dt className="mem-stat-lbl">Total available</dt><dd className="mem-stat-val"><TelemetryValue value={memory.availableMb} formatter={(v) => formatBinaryMb(v, 1)} /></dd></div>
            <div className="mem-stat"><dt className="mem-stat-lbl">Committed</dt><dd className="mem-stat-val"><TelemetryValue value={memory.committedMb} formatter={(v) => formatBinaryMb(v, 1)} /></dd></div>
            <div className="mem-stat"><dt className="mem-stat-lbl">Pagefile used</dt><dd className="mem-stat-val"><TelemetryValue value={memory.swapUsedMb} formatter={(v) => formatBinaryMb(v, 2)} /></dd></div>
          </dl>
        </div>
      ) : <p className="card-hw">Waiting for memory telemetry.</p>}
    </MetricCard>
  );
}

function MemoryModules() {
  const modules = useStaticSystemInfo()?.memoryModules;
  return (
    <MetricCard title="Physical memory modules" className="span-5"
      status={modules?.length ? <span className="num">{formatCount(modules.length)} installed</span> : undefined}>
      {modules?.length ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-[var(--text-muted)]">
              <tr>{["Slot", "Capacity", "Speed", "Manufacturer"].map((heading, index) => (
                <th key={heading} scope="col" className={`px-2 py-2 font-medium ${index === 1 || index === 2 ? "text-right" : ""}`}>{heading}</th>
              ))}</tr>
            </thead>
            <tbody>
              {modules.map((module, index) => (
                <tr key={`${module.slot}-${index}`} className="border-t border-[var(--border-hairline)]">
                  <th scope="row" className="num px-2 py-3 font-medium">{module.slot || "—"}</th>
                  <td className="px-2 py-3 text-right whitespace-nowrap"><TelemetryValue value={module.capacityMb} formatter={(v) => formatBinaryMb(v, 0)} /></td>
                  <td className="px-2 py-3 text-right whitespace-nowrap"><TelemetryValue value={module.speedMhz} unit="MT/s" digits={0} /></td>
                  <td className="px-2 py-3">{module.manufacturer || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="card-hw">{modules ? "No DIMM inventory reported." : "Waiting for system information."}</p>}
    </MetricCard>
  );
}

export default function MemoryPage() {
  return (
    <>
      <MemoryOverview />
      <MetricCard title="Memory usage" subtitle="Physical memory in use over time" className="span-7">
        <UPlotAreaChart label="Physical memory utilization history" unit="%" range={[0, 100]} height={224} series={memorySeries} />
      </MetricCard>
      <MemoryModules />
    </>
  );
}
