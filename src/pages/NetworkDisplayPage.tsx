import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Monitor } from "lucide-react";
import { MetricBar } from "../components/charts/MetricBar";
import { UPlotAreaChart, type ChartSeries } from "../components/charts/UPlotAreaChart";
import { MetricCard } from "../components/layout/MetricCard";
import { TelemetryValue } from "../components/layout/TelemetryValue";
import type { FpsMetrics } from "../contracts/fps";
import type { NetworkMetrics } from "../contracts/telemetry";
import { pickDefaultAdapter, telemetryHistory, useFpsTelemetry, useNetworkList, useStaticSystemInfo } from "../stores/telemetryStore";
import { useUiStore } from "../stores/uiStore";
import { formatCount } from "../utils/format";

const units = { Mbps: 8 / 1e6, "MB/s": 1 / 1e6, "KB/s": 1 / 1000 };
type Unit = keyof typeof units;
type UnitSelection = Unit | "Auto";
const select = "status-tag cursor-pointer border-0 bg-[var(--bg-inset)] text-[var(--text-secondary)] hover:bg-[var(--bg-card-hover)]";
const frameSeries: readonly ChartSeries[] = [
  { metric: "frameTimeMs", label: "Frame time" },
  { metric: "gpuBusyMs", label: "GPU busy", color: "var(--emerald)" },
];
const fpsSeries: readonly ChartSeries[] = [{ metric: "fps", label: "FPS", color: "var(--emerald)" }];

function autoByteUnit(adapter: NetworkMetrics): Unit {
  const samples: (number | null)[] = [];
  let peak = Math.max(adapter.rxBytesPerSec, adapter.txBytesPerSec);
  for (const key of ["rxBytesPerSec", "txBytesPerSec"] as const) {
    telemetryHistory.copyValues(["network", adapter.interfaceName, key], samples);
    for (const sample of samples) peak = Math.max(peak, sample ?? 0);
  }
  return peak >= 1e6 ? "MB/s" : "KB/s";
}

function NetworkPanel() {
  const adapters = useNetworkList();
  const networkUnitMode = useUiStore((state) => state.networkUnitMode);
  const setNetworkUnitMode = useUiStore((state) => state.setNetworkUnitMode);
  const [selected, setSelected] = useState<string>();
  const [selection, setSelection] = useState<UnitSelection>(() => (networkUnitMode === "byterate" ? "MB/s" : "Auto"));

  const adapter = adapters.find(({ interfaceName }) => interfaceName === selected)
    ?? pickDefaultAdapter(adapters);
  const unit: Unit = selection === "Auto"
    ? (networkUnitMode === "byterate" && adapter ? autoByteUnit(adapter) : "Mbps")
    : selection;
  const multiplier = units[unit];

  const series = useMemo<readonly ChartSeries[]>(
    () => (adapter ? [
      { metric: ["network", adapter.interfaceName, "rxBytesPerSec"], label: "Download", multiplier },
      { metric: ["network", adapter.interfaceName, "txBytesPerSec"], label: "Upload", multiplier, color: "var(--emerald)" },
    ] : []),
    [adapter?.interfaceName, multiplier],
  );

  function handleUnitChange(next: UnitSelection) {
    setSelection(next);
    if (next === "Mbps" || next === "Auto") setNetworkUnitMode("bitrate");
    else setNetworkUnitMode("byterate");
  }

  return (
    <MetricCard title="Network throughput" subtitle={adapter?.interfaceName} className="span-7" tone={adapter?.isUp ? "emerald" : "amber"}
      status={adapter ? adapter.isUp ? "Connected" : "Disconnected" : undefined}>
      {adapter ? (
        <>
          <div className="mb-4 flex flex-wrap justify-between gap-2">
            <label className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
              Interface
              <select className={select} value={adapter.interfaceName} onChange={(event) => setSelected(event.target.value)}>
                {adapters.map(({ interfaceName }) => <option key={interfaceName}>{interfaceName}</option>)}
              </select>
            </label>
            <label className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
              Throughput unit
              <select className={select} value={selection} onChange={(event) => handleUnitChange(event.target.value as UnitSelection)}>
                <option value="Auto">Auto (Mbps)</option>
                {Object.keys(units).map((option) => <option key={option}>{option}</option>)}
              </select>
            </label>
          </div>
          <dl className="net-stats">
            <div className="net-item">
              <dt className="net-lbl flex items-center gap-1"><ArrowDown aria-hidden="true" size={12} />Download</dt>
              <dd className="net-val" style={{ color: "var(--sky)" }}><TelemetryValue value={adapter.rxBytesPerSec * multiplier} unit={unit} /></dd>
            </div>
            <div className="net-item">
              <dt className="net-lbl flex items-center gap-1"><ArrowUp aria-hidden="true" size={12} />Upload</dt>
              <dd className="net-val" style={{ color: "var(--emerald)" }}><TelemetryValue value={adapter.txBytesPerSec * multiplier} unit={unit} /></dd>
            </div>
            <div className="net-item">
              <dt className="net-lbl">Link speed</dt>
              <dd className="net-val"><TelemetryValue value={adapter.isUp ? adapter.linkSpeedMbps : null} unit="Mbps" digits={0} unavailable="The interface is disconnected." /></dd>
            </div>
          </dl>
          <UPlotAreaChart label={`${adapter.interfaceName} download and upload history`} unit={unit} height={189} series={series} />
        </>
      ) : <p className="card-hw">No network interfaces reported.</p>}
    </MetricCard>
  );
}

function DisplayPanel() {
  const displays = useStaticSystemInfo()?.displays;
  return (
    <MetricCard title="Connected displays" className="span-5" status={displays ? <span className="num">{formatCount(displays.length)} connected</span> : undefined}>
      {displays?.length ? (
        <ul className="grid gap-2">
          {displays.map((display) => (
            <li key={display.id} className="gpu-unit flex items-center gap-3">
              <div className="flex h-12 w-12 flex-none items-center justify-center rounded-[var(--radius-sm)] bg-[var(--bg-card)]"
                style={{ color: display.isPrimary ? "var(--sky)" : "var(--text-caption)" }}>
                <Monitor aria-hidden="true" size={24} strokeWidth={1.5} />
              </div>
              <div className="min-w-0 grow">
                <h3 className="gpu-name wrap-break-word">{display.name}</h3>
                <p className="card-hw num">{display.width} × {display.height} · {display.refreshRateHz.toFixed(0)} Hz</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  {display.isPrimary && <span className="status-tag status-sky">Primary</span>}
                  <span className={`status-tag${display.hdrEnabled ? " status-emerald" : ""}`}>{display.hdrEnabled ? "HDR On" : "HDR Off"}</span>
                  <span className="status-tag num">{display.bitsPerColor}-bit</span>
                </div>
              </div>
            </li>
          ))}
        </ul>
      ) : <p className="card-hw">{displays ? "No connected displays reported." : "Waiting for display inventory."}</p>}
    </MetricCard>
  );
}

type FpsStatus = "active" | "idle" | "no_permission" | "missing_binary" | "paused";

function FramePanel() {
  const fps = useFpsTelemetry() as (FpsMetrics & { status?: FpsStatus }) | null;
  const active = fps?.status === "active" || Boolean(fps?.activeProcess || fps?.currentFps != null || fps?.avgFrameTimeMs != null);
  const frameTime = fps?.avgFrameTimeMs;
  const busy = fps?.gpuBusyMs;
  const share = frameTime != null && frameTime > 0 && busy != null ? Math.min(1, Math.max(0, busy / frameTime)) : null;
  const bound = share == null ? "Comparison unavailable" : share >= 0.9 ? "Likely GPU-bound"
    : share <= 0.75 ? "Likely CPU-side or frame-rate limited" : "GPU has some headroom";
  const subtitle = !fps
    ? "Waiting for frame telemetry"
    : fps.status === "no_permission"
      ? "Requires Admin or Performance Log Users for FPS"
      : fps.status === "missing_binary"
        ? "PresentMon sidecar missing"
        : fps.status === "paused"
          ? "Polling paused"
          : fps.status === "idle"
            ? "Idle · Launch a 3D app"
            : fps.activeProcess ?? (active ? "Active process unavailable" : "Idle · Launch a 3D app");
  const statusBadge = !fps
    ? undefined
    : fps.status === "no_permission"
      ? "No permission"
      : fps.status === "missing_binary"
        ? "Unavailable"
        : fps.status === "paused"
          ? "Paused"
          : active
            ? "Live"
            : "Idle";
  const tone = active ? "emerald" : fps?.status === "no_permission" || fps?.status === "missing_binary" ? "amber" : "sky";
  const unavailable = fps?.status === "no_permission"
    ? "Requires Admin or Performance Log Users for FPS."
    : fps?.status === "missing_binary"
      ? "PresentMon sidecar missing."
      : active
        ? "This frame metric was not reported."
        : "No active 3D window.";
  const readings = [
    { label: "Current FPS", value: fps?.currentFps, unit: "FPS", digits: 0 },
    { label: <><span className="num">1%</span> low</>, value: fps?.onePercentLowFps, unit: "FPS", digits: 0 },
    { label: "Average frame time", value: frameTime, unit: "ms", digits: 2 },
    { label: "GPU busy", value: busy, unit: "ms", digits: 2 },
  ];

  return (
    <MetricCard title="Live frame performance" className="span-12" tone={tone}
      subtitle={subtitle}
      status={statusBadge}>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {readings.map(({ label, value, unit, digits }, index) => (
          <div className="mem-stat" key={index}>
            <dt className="mem-stat-lbl">{label}</dt>
            <dd className="mem-stat-val"><TelemetryValue value={value} unit={unit} digits={digits} unavailable={unavailable} /></dd>
          </div>
        ))}
      </dl>
      {share != null && (
        <div className="gpu-unit my-4">
          <div className="gpu-unit-top flex-wrap gap-2">
            <span className="gpu-name" title="Estimated from GPU busy divided by average frame time.">GPU share of frame time</span>
            <span className="text-xs text-[var(--text-muted)]">{bound} · <TelemetryValue value={share * 100} unit="%" digits={0} /></span>
          </div>
          <MetricBar label="GPU share of average frame time" value={share * 100} tone={share >= 0.9 ? "amber" : "emerald"} />
        </div>
      )}
      <div className="mt-4 grid gap-5 md:grid-cols-2">
        <div className="min-w-0">
          <h3 className="card-title">Frame rate</h3>
          <UPlotAreaChart label="Live frame rate history" unit="FPS" height={160} series={fpsSeries} />
        </div>
        <div className="min-w-0">
          <h3 className="card-title flex flex-wrap gap-x-3">
            <span style={{ color: "var(--sky)" }}>Frame time</span>
            <span style={{ color: "var(--emerald)" }}>GPU busy</span>
          </h3>
          <UPlotAreaChart label="Frame time and GPU busy history" unit="ms" height={160} series={frameSeries} />
        </div>
      </div>
    </MetricCard>
  );
}

export default function NetworkDisplayPage() {
  return <><NetworkPanel /><DisplayPanel /><FramePanel /></>;
}
