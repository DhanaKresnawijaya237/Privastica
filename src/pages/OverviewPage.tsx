import { useMemo, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, GripVertical, PinOff } from "lucide-react";
import { MetricBar } from "../components/charts/MetricBar";
import { UPlotSparkline, type ChartSeries } from "../components/charts/UPlotSparkline";
import { MetricCard } from "../components/layout/MetricCard";
import { TelemetryValue } from "../components/layout/TelemetryValue";
import type { FpsMetrics } from "../contracts/fps";
import type { OverviewRow } from "../contracts/settings";
import {
  HISTORY_CAPACITY, memoryUsedPct, useCpuTelemetry, useDiskTelemetry, useFpsTelemetry,
  useGpuList, useMemoryTelemetry, useNetworkTelemetry, useSensorsList, useStaticSystemInfo,
} from "../stores/telemetryStore";
import { normalizeOverviewRowOrder, useUiStore, type Route } from "../stores/uiStore";
import {
  formatBinaryMb, formatBitrate, formatByteRate, formatClock, formatCount,
  formatPower, formatStorageBytes, formatTemp,
} from "../utils/format";
import { resolveSelectedGpu, shortGpuLabel } from "../utils/gpu";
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
    <MetricCard title="CPU" subtitle={system?.cpuModel ?? "Waiting for system information"} className="span-6"
      status={cpu ? "Live" : undefined} value={<TelemetryValue value={cpu?.totalUsagePct} />} unit={cpu ? "%" : undefined}
      onClick={() => open("cpu")} secondary={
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

function GraphicsCard() {
  const gpus = useGpuList();
  const selectedGpuId = useUiStore((state) => state.selectedGpuId);
  const setSelectedGpuId = useUiStore((state) => state.setSelectedGpuId);
  const gpu = useMemo(() => resolveSelectedGpu(gpus, selectedGpuId), [gpus, selectedGpuId]);

  const series = useMemo<readonly ChartSeries[]>(
    () => (gpu ? [{ metric: ["gpu", gpu.id, "usagePct"], label: "GPU utilization", color: "var(--emerald)" }] : []),
    [gpu?.id],
  );

  const switcher = gpus.length > 1 ? (
    <div className="gpu-switcher" role="group" aria-label="Select GPU" onClick={(e) => e.stopPropagation()}>
      {gpus.map((item) => (
        <button
          key={item.id}
          type="button"
          className="gpu-switcher-btn"
          aria-pressed={item.id === gpu?.id}
          title={item.name}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedGpuId(item.id);
          }}
        >
          {shortGpuLabel(item.name)}
        </button>
      ))}
    </div>
  ) : undefined;

  return (
    <MetricCard
      title="Graphics"
      subtitle={gpu?.name ?? "Waiting for graphics telemetry"}
      className="span-6"
      tone="emerald"
      status={gpus.length === 1 ? "Live" : undefined}
      headerAction={switcher}
      value={<TelemetryValue value={gpu?.usagePct} />}
      unit={gpu ? "%" : undefined}
      onClick={() => open("gpu")}
      secondary={
        <>
          <SubMetric label="VRAM" value={gpu?.vramUsedMb} formatter={(v) => formatBinaryMb(v, 1)} />
          <SubMetric label="Temp" value={gpu?.tempC} formatter={(v) => formatTemp(v, 1)} color="var(--emerald)" unavailable="This adapter did not report a temperature." />
          <SubMetric label="Power" value={gpu?.powerW} formatter={(v) => formatPower(v, 1)} unavailable="This adapter did not report power draw." />
        </>
      }
      footer={
        <>
          <span>Up to <span className="num">{formatCount(HISTORY_CAPACITY)}</span> samples</span>
          {gpu && (
            <span className="card-foot-mono num">
              <TelemetryValue value={gpu.vramUsedMb} formatter={(v) => formatBinaryMb(v, 1)} />
              {" / "}
              <TelemetryValue value={gpu.vramTotalMb > 0 ? gpu.vramTotalMb : null} formatter={(v) => formatBinaryMb(v, 1)} /> VRAM
            </span>
          )}
        </>
      }
    >
      <div className="chart-box pointer-events-none">
        <UPlotSparkline label={gpu ? `${gpu.name} utilization history` : "GPU utilization history"} height={112} series={series} range={[0, 100]} grid />
      </div>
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

type FpsStatus = "active" | "idle" | "no_permission" | "missing_binary" | "paused";

function describeFpsStatus(fps: (FpsMetrics & { status?: FpsStatus }) | null): string {
  if (!fps) return "Waiting for frame telemetry";
  switch (fps.status) {
    case "no_permission":
      return "Requires Admin or Performance Log Users for FPS";
    case "missing_binary":
      return "PresentMon sidecar missing";
    case "paused":
      return "Polling paused";
    case "idle":
      return "Idle · Launch a 3D app";
    case "active":
      return fps.activeProcess ?? "Active process unavailable";
    default:
      return fps.activeProcess ?? (fps.currentFps != null ? "Active process unavailable" : "Idle · Launch a 3D app");
  }
}

function DisplayCard() {
  const displays = useStaticSystemInfo()?.displays;
  const primary = displays?.find((display) => display.isPrimary);
  const fps = useFpsTelemetry() as (FpsMetrics & { status?: FpsStatus }) | null;
  const statusText = describeFpsStatus(fps);
  const unavailable = fps?.status === "no_permission"
    ? "Requires Admin or Performance Log Users for FPS."
    : fps?.status === "missing_binary"
      ? "PresentMon sidecar missing."
      : fps?.activeProcess
        ? "Frame rate was not reported for the active process."
        : "No active 3D window.";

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
        <span className="min-w-0 truncate" title={statusText}>{statusText}</span>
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

const ROW_LABELS: Record<OverviewRow, string> = {
  processors: "CPU & Graphics",
  system: "Memory, Storage & Display",
  network: "Network",
};

function renderOverviewRow(row: OverviewRow): ReactNode {
  switch (row) {
    case "processors":
      return (
        <>
          <CpuCard />
          <GraphicsCard />
        </>
      );
    case "system":
      return (
        <>
          <MemoryCard />
          <StorageCard />
          <DisplayCard />
        </>
      );
    case "network":
      return <NetworkCard />;
  }
}

export default function OverviewPage() {
  const storedOrder = useUiStore((state) => state.overviewRowOrder);
  const setOverviewRowOrder = useUiStore((state) => state.setOverviewRowOrder);
  const rowOrder = useMemo(() => normalizeOverviewRowOrder(storedOrder), [storedOrder]);
  const [draggingRow, setDraggingRow] = useState<OverviewRow | null>(null);
  const [dropTarget, setDropTarget] = useState<OverviewRow | null>(null);

  function moveRow(fromIndex: number, toIndex: number) {
    if (fromIndex === toIndex || toIndex < 0 || toIndex >= rowOrder.length) return;
    const next = [...rowOrder];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    setOverviewRowOrder(next);
  }

  return (
    <>
      <PinnedSensors />
      {rowOrder.map((row, index) => {
        const isDragging = draggingRow === row;
        const isDropTarget = dropTarget === row && draggingRow !== null && draggingRow !== row;
        return (
          <div
            key={row}
            className={`overview-row span-12${isDragging ? " overview-row-dragging" : ""}${isDropTarget ? " overview-row-drop" : ""}`}
            onDragOver={(event) => {
              if (!draggingRow || draggingRow === row) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
              if (dropTarget !== row) setDropTarget(row);
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null) && dropTarget === row) {
                setDropTarget(null);
              }
            }}
            onDrop={(event) => {
              event.preventDefault();
              if (draggingRow && draggingRow !== row) {
                const fromIndex = rowOrder.indexOf(draggingRow);
                const toIndex = rowOrder.indexOf(row);
                if (fromIndex >= 0 && toIndex >= 0) moveRow(fromIndex, toIndex);
              }
              setDraggingRow(null);
              setDropTarget(null);
            }}
          >
            <div className="overview-row-controls" aria-label={`Reorder ${ROW_LABELS[row]} row`}>
              <span
                className="overview-drag-handle"
                draggable
                title={`Drag to reorder ${ROW_LABELS[row]}`}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", row);
                  setDraggingRow(row);
                }}
                onDragEnd={() => {
                  setDraggingRow(null);
                  setDropTarget(null);
                }}
              >
                <GripVertical size={13} aria-hidden="true" />
                <span>{ROW_LABELS[row]}</span>
              </span>
              <button
                type="button"
                className="overview-move-btn"
                disabled={index === 0}
                aria-label={`Move ${ROW_LABELS[row]} row up`}
                title="Move row up"
                onClick={() => moveRow(index, index - 1)}
              >
                <ArrowUp size={12} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="overview-move-btn"
                disabled={index === rowOrder.length - 1}
                aria-label={`Move ${ROW_LABELS[row]} row down`}
                title="Move row down"
                onClick={() => moveRow(index, index + 1)}
              >
                <ArrowDown size={12} aria-hidden="true" />
              </button>
            </div>
            <div className="overview-row-grid">
              {renderOverviewRow(row)}
            </div>
          </div>
        );
      })}
    </>
  );
}
