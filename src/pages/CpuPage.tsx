import { useMemo, useState } from "react";
import { UPlotAreaChart, type ChartSeries } from "../components/charts/UPlotAreaChart";
import { MetricCard } from "../components/layout/MetricCard";
import { TelemetryValue } from "../components/layout/TelemetryValue";
import { useCpuTelemetry, useStaticSystemInfo } from "../stores/telemetryStore";
import { formatClock, formatCount, formatPower, formatTemp } from "../utils/format";

const select = "status-tag cursor-pointer border-0 bg-[var(--bg-inset)] text-[var(--text-secondary)] hover:bg-[var(--bg-card-hover)]";
const utilization: readonly ChartSeries[] = [{ metric: "cpuUsagePct", label: "Utilization" }];
const cpuCharts = {
  "Package temperature": { metric: "cpuTempC", unit: "°C", color: "var(--emerald)" },
  Clock: { metric: "cpuClockMhz", unit: "GHz", multiplier: 0.001, color: "var(--sky)" },
  "Package power": { metric: "cpuPowerW", unit: "W", color: "var(--amber)" },
} as const;
type CpuChart = keyof typeof cpuCharts;

export default function CpuPage() {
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
      <MetricCard
        title="CPU"
        subtitle={system?.cpuModel ?? "Waiting for system information"}
        status={cpu ? "Live" : undefined}
        className="span-12"
        value={<TelemetryValue value={cpu?.totalUsagePct} unit="%" />}
        secondary={
          <>
            <div className="metric-sub">
              <span className="metric-sub-val">
                <TelemetryValue value={cpu?.clockMhz} formatter={(v) => formatClock(v, 2)} />
              </span>
              <span className="metric-sub-lbl">Clock</span>
            </div>
            <div className="metric-sub">
              <span className="metric-sub-val">
                <TelemetryValue
                  value={cpu?.packageTempC}
                  formatter={(v) => formatTemp(v, 1)}
                  unavailable={sensorUnavailable}
                />
              </span>
              <span className="metric-sub-lbl">Package</span>
            </div>
            <div className="metric-sub">
              <span className="metric-sub-val">
                <TelemetryValue
                  value={cpu?.packagePowerW}
                  formatter={(v) => formatPower(v, 1)}
                  unavailable={sensorUnavailable}
                />
              </span>
              <span className="metric-sub-lbl">Power</span>
            </div>
          </>
        }
      >
        <div className="grid gap-5 md:grid-cols-2">
          <div className="min-w-0">
            <h3 className="card-title flex min-h-6 items-center">Utilization</h3>
            <UPlotAreaChart
              label="CPU utilization history"
              series={utilization}
              unit="%"
              range={[0, 100]}
              height={180}
            />
          </div>
          <div className="min-w-0">
            <div className="flex min-h-6 items-center justify-between gap-2">
              <h3 className="card-title">{chart}</h3>
              <select
                className={select}
                aria-label="CPU history metric"
                value={chart}
                onChange={(event) => setChart(event.target.value as CpuChart)}
              >
                {Object.keys(cpuCharts).map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            </div>
            <UPlotAreaChart
              label={`CPU ${chart.toLowerCase()} history`}
              unit={unit}
              series={secondarySeries}
              height={180}
            />
          </div>
        </div>
      </MetricCard>

      <MetricCard
        title="Core utilization"
        subtitle="Individual readings reported by the CPU"
        status={
          cpu?.coreUsagesPct.length ? (
            <span className="num">{formatCount(cpu.coreUsagesPct.length)} readings</span>
          ) : undefined
        }
        className="span-12"
      >
        {cpu?.coreUsagesPct.length ? (
          <ul
            aria-label="Per-core CPU utilization"
            className="grid grid-cols-[repeat(auto-fit,minmax(88px,1fr))] gap-2"
          >
            {cpu.coreUsagesPct.map((usage, index) => {
              const background =
                usage >= 90 ? "var(--rose)" : usage >= 75 ? "var(--amber)" : "var(--sky)";
              return (
                <li
                  key={index}
                  className="rounded-[var(--radius-sm)] px-2.5 py-2"
                  style={{
                    background: `color-mix(in srgb, ${background} ${Math.max(6, usage * 0.38)}%, var(--bg-inset))`,
                  }}
                >
                  <span className="card-hw block">
                    Core <span className="num">{index + 1}</span>
                  </span>
                  <TelemetryValue value={usage} unit="%" />
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="card-hw">No per-core readings available.</p>
        )}
      </MetricCard>
    </>
  );
}
