import { useMemo } from "react";
import { PinOff } from "lucide-react";
import { MetricBar } from "../components/charts/MetricBar";
import { UPlotSparkline, type ChartSeries } from "../components/charts/UPlotSparkline";
import { MetricCard } from "../components/layout/MetricCard";
import { TelemetryValue } from "../components/layout/TelemetryValue";
import {
  HISTORY_CAPACITY, memoryUsedPct, useCpuTelemetry, useDiskTelemetry, useFpsTelemetry,
  useGpuList, useMemoryTelemetry, useNetworkTelemetry, useSensorsList, useStaticSystemInfo,
} from "../stores/telemetryStore";
import { useUiStore, type Route } from "../stores/uiStore";
import {
  formatBinaryMb, formatBitrate, formatByteRate, formatClock, formatCount,
  formatPower, formatStorageBytes, formatTemp,
} from "../utils/format";
import { MemoryAllocation } from "./MemoryPage";

const cpuSeries: readonly ChartSeries[] = [{ metric: "cpuUsagePct", label: "CPU utilization" }];

const open = (route: Route) => useUiStore.getState().setRoute(route);

function SubMetric({ label, value, unit, digits, formatter, color, unavailable }: {
  label: string;
  value?: number | null;
  unit?: string;
  digits?: number;
  formatter?: (value: number) => string;
  color?: string;
  unavailable?: string;
}) {
  return (
    <div className="metric-sub">
      <span className="metric-sub-val min-w-[8ch] text-right" style={{ color }}>
        <TelemetryValue value={value} unit={unit} digits={digits} formatter={formatter} unavailable={unavailable} />
      </span>
      <span className="metric-sub-lbl">{label}</span>
    </div>
  );
}

function CpuCard() {
  const cpu = useCpuTelemetry();
  const system = useStaticSystemInfo();
  const sensorUnavailable = system?.capabilities.lhmConnected
    ? "The CPU package sensor did not report a reading."
    : "CPU package readings require access to the hardware sensors through LibreHardwareMonitor.";

  return (
    <MetricCard title="CPU" subtitle={system?.cpuModel ?? "Waiting for system information"} className="span-7"
      status={cpu ? "Live" : undefined} value={<TelemetryValue value={cpu?.totalUsagePct} />} unit={cpu ? "%" : undefined}
      onClick={() => open("cpu-gpu")} secondary={
        <>
          <SubMetric label="Clock" value={cpu?.clockMhz} formatter={(v) => formatClock(v, 2)} />
          <SubMetric label="Package" value={cpu?.packageTempC} formatter={(v) => formatTemp(v, 1)} color="var(--emerald)" unavailable={sensorUnavailable} />
          <SubMetric label="Power" value={cpu?.packagePowerW} formatter={(v) => formatPower(v, 1)} unavailable={sensorUnavailable} />
        </>
      } footer={
        <>
          <span>Up to <span className="num">{formatCount(HISTORY_CAPACITY)}</span> samples</span>
          {cpu && <span className="card-foot-mono num">{formatCount(cpu.coreUsagesPct.length)} core readings</span>}
        </>
      }>
      <div className="chart-box pointer-events-none">
        <UPlotSparkline label="CPU utilization history" height={112} series={cpuSeries} range={[0, 100]} grid />
      </div>
    </MetricCard>
  );
}

function GpuSparkline({ id, name, color }: { id: string; name: string; color: string }) {
  const series = useMemo<readonly ChartSeries[]>(
    () => [{ metric: ["gpu", id, "usagePct"], label: "Utilization", color }],
    [id, color],
  );
  return <UPlotSparkline label={`${name} utilization history`} range={[0, 100]} height={21} series={series} />;
}

function GraphicsCard() {
  const gpus = useGpuList();
  return (
    <MetricCard title="Graphics" subtitle="Graphics adapters" status={gpus.length ? <span className="num">{formatCount(gpus.length)} detected</span> : undefined}
      tone="emerald" className="span-5" onClick={() => open("cpu-gpu")}>
      {gpus.length ? <div className="gpu-stack">
        {gpus.map((gpu, index) => {
          const tone = index === 0 ? "emerald" : "sky";
          const color = index === 0 ? "var(--emerald)" : "var(--sky)";
          return (
            <div className="gpu-unit" key={gpu.id}>
              <div className="gpu-unit-top gap-2">
                <span className="gpu-name truncate" title={gpu.name}>{gpu.name}</span>
                <div className="pointer-events-none ml-auto w-12 shrink-0 sm:w-16">
                  <GpuSparkline id={gpu.id} name={gpu.name} color={color} />
                </div>
                <span className="gpu-val num min-w-[6ch] shrink-0 text-right" style={{ color }}>
                  <TelemetryValue value={gpu.usagePct} unit="%" />
                </span>
              </div>
              <MetricBar value={gpu.vramUsedMb} max={gpu.vramTotalMb} label={`${gpu.name} VRAM in use`} tone={tone} />
              <div className="gpu-meta num flex-wrap gap-x-2">
                <span>
                  <TelemetryValue value={gpu.tempC} formatter={(v) => formatTemp(v, 1)} unavailable="This adapter did not report a temperature." />
                  {" · "}
                  <TelemetryValue value={gpu.powerW} formatter={(v) => formatPower(v, 1)} unavailable="This adapter did not report power draw." />
                </span>
                <span>
                  <TelemetryValue value={gpu.vramUsedMb} formatter={(v) => formatBinaryMb(v, 1)} />
                  {" / "}
                  <TelemetryValue value={gpu.vramTotalMb > 0 ? gpu.vramTotalMb : null} formatter={(v) => formatBinaryMb(v, 1)} /> VRAM
                </span>
              </div>
            </div>
          );
        })}
      </div> : <p className="card-hw">Waiting for graphics telemetry.</p>}
    </MetricCard>
  );
}

function MemoryCard() {
  const memory = useMemoryTelemetry();
  const modules = useStaticSystemInfo()?.memoryModules;
  const speed = modules?.[0]?.speedMhz;
  const uniformSpeed = speed && modules?.every((module) => module.speedMhz === speed);
  return (
    <MetricCard title="Memory" subtitle={memory ? <><TelemetryValue value={memory.totalMb} formatter={(v) => formatBinaryMb(v, 0)} /> installed</> : undefined}
      className="span-4" onClick={() => open("memory")}
      status={memory ? <TelemetryValue value={memoryUsedPct(memory.usedMb, memory.totalMb)} unit="%" /> : undefined}
      value={<TelemetryValue value={memory && memory.usedMb / 1024} />} unit={memory ? "GiB" : undefined}
      secondary={<SubMetric label="Available" value={memory?.availableMb} formatter={(v) => formatBinaryMb(v, 1)} />}
      footer={modules?.length ? <><span><span className="num">{formatCount(modules.length)}</span> DIMMs</span>{uniformSpeed && <TelemetryValue value={speed} digits={0} unit="MT/s" />}</> : undefined}>
      {memory && <MemoryAllocation memory={memory} compact />}
    </MetricCard>
  );
}

function StorageCard() {
  const drives = useStaticSystemInfo()?.drives ?? [];
  const mountedDrives = drives.filter((drive) => Boolean(drive.mountPoint?.trim()) && drive.totalBytes > 0);
  const disks = useDiskTelemetry();
  const first = mountedDrives[0] ?? drives[0];
  const used = first && Math.max(first.totalBytes - first.freeBytes, 0);
  const pct = first && used != null && first.totalBytes > 0 ? Math.min(100, used / first.totalBytes * 100) : null;
  const disk = disks.find(({ id }) => id === first?.id);
  const readBps = disks.length ? disks.reduce((sum, item) => sum + item.readBytesPerSec, 0) : null;
  const writeBps = disks.length ? disks.reduce((sum, item) => sum + item.writeBytesPerSec, 0) : null;
  const tone = first?.smartStatus === "Healthy" ? "emerald" : first?.smartStatus === "Critical" ? "rose"
    : first?.smartStatus === "Warning" ? "amber" : "sky";
  const donutTone = pct != null && pct >= 92 ? "rose" : pct != null && pct >= 80 ? "amber" : "sky";

  return (
    <MetricCard title="Storage" subtitle={first ? <>{first.model} · {first.fileSystem}</> : undefined}
      className="span-4" onClick={() => open("storage")} status={first?.smartStatus} tone={tone}
      footer={first && <><span>SMART · <TelemetryValue value={disk?.tempC} formatter={(v) => formatTemp(v, 1)} unavailable="This drive did not report a temperature." /></span><span className="card-foot-mono"><TelemetryValue value={first.totalBytes} formatter={formatStorageBytes} /> total</span></>}>
      <div className="storage-body" style={{ gap: 12 }}>
        <div className="donut-wrap" style={{ width: 90, height: 90, borderRadius: "50%", background: `conic-gradient(var(--${donutTone}) ${pct ?? 0}%, var(--donut-free) 0)` }}>
          <div className="donut-center rounded-full bg-[var(--bg-inset)]" style={{ inset: 10 }}>
            <span className="donut-pct num"><TelemetryValue value={pct} digits={0} unit="%" /></span>
            <span className="donut-lbl">used</span>
          </div>
        </div>
        <dl className="storage-details min-w-0">
          <div className="storage-row"><dt className="card-hw">Used</dt><dd><TelemetryValue value={used} formatter={formatStorageBytes} /></dd></div>
          <div className="storage-row"><dt className="card-hw">Free</dt><dd><TelemetryValue value={first?.freeBytes} formatter={formatStorageBytes} /></dd></div>
          <div className="storage-row"><dt className="card-hw">Read</dt><dd><TelemetryValue value={readBps} formatter={(v) => formatByteRate(v, 1)} /></dd></div>
          <div className="storage-row"><dt className="card-hw">Write</dt><dd><TelemetryValue value={writeBps} formatter={(v) => formatByteRate(v, 1)} /></dd></div>
        </dl>
      </div>
      {mountedDrives.length > 0 && (
        <div className="mb-3 grid gap-2">
          {mountedDrives.map((drive) => {
            const driveUsed = Math.max(drive.totalBytes - drive.freeBytes, 0);
            return (
              <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2" key={drive.mountPoint || drive.id}>
                <span className="card-hw num" title={`${drive.mountPoint} · ${drive.model}`}>{drive.mountPoint}</span>
                <MetricBar
                  label={`${drive.mountPoint} used space`}
                  value={driveUsed}
                  max={drive.totalBytes}
                  warmAt={80}
                  criticalAt={92}
                />
                <span className="card-hw num whitespace-nowrap text-right text-[11px]">
                  <TelemetryValue value={drive.freeBytes} formatter={formatStorageBytes} /> free
                </span>
              </div>
            );
          })}
        </div>
      )}
    </MetricCard>
  );
}

function DisplayCard() {
  const displays = useStaticSystemInfo()?.displays;
  const primary = displays?.find((display) => display.isPrimary);
  const fps = useFpsTelemetry();
  const active = fps?.currentFps != null;
  const unavailable = fps?.activeProcess ? "Frame rate was not reported for the active process." : "No active 3D window.";

  return (
    <MetricCard title="Displays & FPS" subtitle={primary ? `${primary.name} · Primary display` : undefined}
      className="span-4" status={primary ? primary.hdrEnabled ? "HDR On" : "HDR Off" : undefined}
      tone={primary?.hdrEnabled ? "emerald" : "sky"} onClick={() => open("network-display")}
      footer={displays && <><span><span className="num">{formatCount(displays.length)}</span> connected {displays.length === 1 ? "display" : "displays"}</span>{primary && <span className="card-foot-mono num">{primary.bitsPerColor}-bit color</span>}</>}>
      <div className="display-grid">
        <div className="display-tile">
          <span className="display-tile-lbl">Active FPS</span>
          <span className="display-tile-val num" style={{ color: "var(--emerald)" }}><TelemetryValue value={fps?.currentFps} digits={0} unavailable={unavailable} /></span>
          <span className="display-tile-sub"><TelemetryValue value={fps?.avgFrameTimeMs} unit="ms" unavailable={unavailable} /> frame</span>
        </div>
        <div className="display-tile">
          <span className="display-tile-lbl">Refresh rate</span>
          <span className="display-tile-val num"><TelemetryValue value={primary?.refreshRateHz} unit="Hz" digits={0} /></span>
          <span className="display-tile-sub num">{primary ? `${primary.width} × ${primary.height}` : <TelemetryValue />}</span>
        </div>
      </div>
      <MetricBar label="Frame rate relative to display refresh rate" value={fps?.currentFps ?? null} max={primary?.refreshRateHz ?? 0} tone="emerald" />
      <div className="mb-3 mt-2 flex flex-wrap justify-between gap-x-2 text-[11px] text-[var(--text-muted)]">
        <span className="min-w-0 truncate" title={fps?.activeProcess ?? undefined}>{fps?.activeProcess ?? (active ? "Active process unavailable" : fps ? "Idle · No active 3D app" : "Waiting for frame telemetry")}</span>
        <span className="whitespace-nowrap"><span className="num">1%</span> low · <TelemetryValue value={fps?.onePercentLowFps} digits={0} unit="FPS" unavailable={unavailable} /></span>
      </div>
    </MetricCard>
  );
}

function NetworkCard() {
  const adapter = useNetworkTelemetry();
  const networkUnitMode = useUiStore((state) => state.networkUnitMode);
  const multiplier = networkUnitMode === "byterate" ? 1 / 1e6 : 8 / 1e6;
  const formatRate = networkUnitMode === "byterate" ? formatByteRate : formatBitrate;

  const series = useMemo<readonly ChartSeries[]>(
    () => (adapter ? [
      { metric: ["network", adapter.interfaceName, "rxBytesPerSec"], label: "Download", multiplier },
      { metric: ["network", adapter.interfaceName, "txBytesPerSec"], label: "Upload", multiplier, color: "var(--emerald)" },
    ] : []),
    [adapter?.interfaceName, multiplier],
  );

  return (
    <MetricCard title="Network" subtitle={adapter?.interfaceName ?? "Waiting for network telemetry"}
      className="span-12" onClick={() => open("network-display")}
      status={adapter ? adapter.isUp ? <><TelemetryValue value={adapter.linkSpeedMbps} digits={0} unit="Mbps" /> link</> : "Disconnected" : undefined}
      tone={adapter?.isUp ? "emerald" : "amber"}
      footer={adapter && <><span>{adapter.isUp ? "Connected" : "Disconnected"}</span><span>Up to <span className="num">{formatCount(HISTORY_CAPACITY)}</span> samples</span></>}>
      <div className="net-stats">
        <div className="net-item">
          <span className="net-lbl">↓ Download</span>
          <span className="net-val num" style={{ color: "var(--sky)" }}>
            <TelemetryValue value={adapter?.rxBytesPerSec} formatter={(v) => formatRate(v, 1)} />
          </span>
        </div>
        <div className="net-item">
          <span className="net-lbl">↑ Upload</span>
          <span className="net-val num" style={{ color: "var(--emerald)" }}>
            <TelemetryValue value={adapter?.txBytesPerSec} formatter={(v) => formatRate(v, 1)} />
          </span>
        </div>
      </div>
      <div className="chart-box pointer-events-none">
        <UPlotSparkline label="Network download and upload history" height={112} series={series} grid />
      </div>
    </MetricCard>
  );
}

function PinnedSensors() {
  const ids = useUiStore((state) => state.pinnedSensorIds);
  const sensors = useSensorsList();
  const togglePin = useUiStore((state) => state.togglePinnedSensor);

  return (
    <section className="card span-12 pinned-strip" aria-labelledby="pinned-title">
      <div className="pinned-header">
        <h2 id="pinned-title">Pinned Sensors</h2>
        <button type="button" className="pinned-link" onClick={() => open("sensors")}>
          {ids.length ? "Manage sensors →" : "Pin sensors →"}
        </button>
      </div>
      {ids.length > 0 ? (
        <ul>
          {ids.map((id) => {
            const sensor = sensors.find((item) => item.id === id);
            const name = sensor?.name ?? "Sensor unavailable";
            return (
              <li key={id}>
                <div className="min-w-0">
                  <div className="pinned-name truncate" title={sensor?.hardwareName ?? id}>{name}</div>
                  <strong className="num"><TelemetryValue value={sensor?.value} unit={sensor?.unit} digits={1} /></strong>
                </div>
                <button className="sensor-pin" type="button" onClick={() => togglePin(id)} aria-label={`Unpin ${name}`} title={`Unpin ${name}`}>
                  <PinOff size={14} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="card-hw">No sensors pinned yet. Pin up to 4 hardware readings from the Sensors view.</p>
      )}
    </section>
  );
}

export default function OverviewPage() {
  return <><PinnedSensors /><CpuCard /><GraphicsCard /><MemoryCard /><StorageCard /><DisplayCard /><NetworkCard /></>;
}
