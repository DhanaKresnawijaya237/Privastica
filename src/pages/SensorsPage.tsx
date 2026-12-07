import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Copy, Pin, RotateCcw, Search } from "lucide-react";
import { UPlotSparkline, type ChartSeries } from "../components/charts/UPlotSparkline";
import { TelemetryValue } from "../components/layout/TelemetryValue";
import type { DriverInfo } from "../contracts/system";
import type { SensorReading } from "../contracts/telemetry";
import { resetSensorMinmax, setActiveView } from "../services/ipc";
import { useSensorsList, useStaticSystemInfo, useTelemetryStore } from "../stores/telemetryStore";
import { useUiStore } from "../stores/uiStore";
import { formatCount } from "../utils/format";

const pill = "status-tag cursor-pointer border-0 transition-colors hover:bg-[var(--bg-card-hover)] hover:text-[var(--text-primary)] aria-pressed:bg-[rgba(108,184,216,0.14)] aria-pressed:text-[var(--text-primary)]";
const select = "status-tag cursor-pointer border-0 bg-[var(--bg-inset)] text-[var(--text-secondary)] hover:bg-[var(--bg-card-hover)]";
const sensorGroups = ["All", "CPU", "GPU", "Motherboard", "Storage", "Network"];
const sensorTypes = [
  ["All", "All types"], ["Temperature", "Temp"], ["Clock", "Clock"], ["Power", "Power"],
  ["Fan", "Fan"], ["Voltage", "Voltage"], ["Load", "Load"], ["Data", "Data"], ["Throughput", "Throughput"], ["Other", "Other"],
];
const driverClasses = ["All", "Display", "Net", "Media", "Storage"];
const columnLayout = "grid grid-cols-[minmax(0,1fr)_repeat(3,76px)_54px_74px] items-center gap-x-2 px-3";
const driverColumnLayout = "grid grid-cols-[minmax(180px,2fr)_minmax(80px,0.9fr)_minmax(110px,1.2fr)_minmax(120px,1.2fr)_96px] items-center gap-x-2 px-3";
const rowHeight = 38;
const sortNames = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

type SensorRow = { key: string; group: string; name: string } | { key: string; sensor: SensorReading };
type DriverColumn = keyof DriverInfo;
const driverColumns: { key: DriverColumn; label: string }[] = [
  { key: "deviceName", label: "Device" },
  { key: "deviceClass", label: "Class" },
  { key: "provider", label: "Provider" },
  { key: "version", label: "Version" },
  { key: "date", label: "Driver date" },
];

function searchTokens(query: string) {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function matches(tokens: string[], text: string) {
  const lower = text.toLowerCase();
  return tokens.every((token) => lower.includes(token));
}

function driverClassMatches(filter: string, deviceClass: string) {
  const category = deviceClass.toLowerCase();
  return filter === "All" || category === filter.toLowerCase()
    || (filter === "Storage" && ["diskdrive", "hdc", "scsiadapter", "volume"].includes(category));
}

function getSensorRows(sensors: SensorReading[], query: string, group: string, type: string, sensorId: string | null) {
  const tokens = searchTokens(query);
  const groups = new Map<string, SensorReading[]>();
  let count = 0;
  for (const sensor of sensors) {
    if (sensorId ? sensor.id !== sensorId : (
      (group !== "All" && sensor.hardwareGroup.toLowerCase() !== group.toLowerCase())
      || (type !== "All" && sensor.sensorType !== type)
      || !matches(tokens, `${sensor.name} ${sensor.hardwareGroup} ${sensor.hardwareName} ${sensor.sensorType} ${sensor.id}`)
    )) continue;

    const key = `${sensor.hardwareGroup}\0${sensor.hardwareName}`;
    const readings = groups.get(key);
    if (readings) readings.push(sensor);
    else groups.set(key, [sensor]);
    count++;
  }
  const rows: SensorRow[] = [];
  for (const [key, readings] of groups) {
    rows.push({ key: `hardware-${key}`, group: readings[0].hardwareGroup, name: readings[0].hardwareName });
    for (const sensor of readings) rows.push({ key: sensor.id, sensor });
  }
  return { rows, count };
}

function SearchInput({ label, query, onChange }: { label: string; query: string; onChange: (query: string) => void }) {
  return (
    <label className="flex min-h-8 min-w-0 grow items-center gap-2 rounded-[var(--radius-pill)] bg-[var(--bg-inset)] px-3 text-[var(--text-muted)] focus-within:shadow-[0_0_0_2px_rgba(108,184,216,0.25)]">
      <Search aria-hidden="true" size={15} className="shrink-0" />
      <input aria-label={label} type="search" placeholder={label} className="w-full min-w-0 py-1 text-xs text-[var(--text-primary)] outline-none focus-visible:shadow-none"
        value={query} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

function FilterPills({ label, choices, value, onChange }: { label: string; choices: string[]; value: string; onChange: (option: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
      {choices.map((choice) => <button key={choice} className={pill} type="button" aria-pressed={choice === value} onClick={() => onChange(choice)}>{choice}</button>)}
    </div>
  );
}

function SensorSparkline({ id, name }: { id: string; name: string }) {
  const series = useMemo<readonly ChartSeries[]>(
    () => [{ metric: ["sensor", id], label: name, fill: false }],
    [id, name],
  );
  return <UPlotSparkline label={`${name} history`} height={19} series={series} />;
}

function HardwareSensors() {
  const sensors = useSensorsList();
  const live = useTelemetryStore((state) => state.latest != null);
  const query = useUiStore((state) => state.sensorQuery);
  const sensorId = useUiStore((state) => state.sensorId);
  const setQuery = useUiStore((state) => state.setSensorQuery);
  const pinned = useUiStore((state) => state.pinnedSensorIds);
  const togglePin = useUiStore((state) => state.togglePinnedSensor);
  const [group, setGroup] = useState("All");
  const [type, setType] = useState("All");
  const [resetting, setResetting] = useState(false);
  const [notice, setNotice] = useState<{ text: string; failed?: boolean }>();
  const scroll = useRef<HTMLDivElement>(null);
  const { rows, count } = useMemo(
    () => getSensorRows(sensors, query, group, type, sensorId),
    [sensors, query, group, type, sensorId],
  );
  const list = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => rowHeight,
    getItemKey: (index) => rows[index].key,
    scrollMargin: rowHeight,
    overscan: 6,
  });

  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [query, group, type, sensorId]);

  useLayoutEffect(() => {
    if (sensorId) {
      setGroup("All");
      setType("All");
    }
  }, [sensorId]);

  useEffect(() => {
    if (sensorId) scroll.current?.focus({ preventScroll: true });
  }, [sensorId]);

  async function reset() {
    setResetting(true);
    setNotice(undefined);
    try {
      await resetSensorMinmax();
      setNotice({ text: "Min/max reset. New limits appear with the next sample." });
    } catch (error) {
      setNotice({ text: `Could not reset min/max. ${String(error)}`, failed: true });
    } finally {
      setResetting(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mb-3 grid shrink-0 gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput label="Search sensors" query={query} onChange={setQuery} />
          <label className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
            Type
            <select className={select} value={type} onChange={(event) => {
              if (sensorId) setQuery("");
              setType(event.target.value);
            }}>
              {sensorTypes.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          <button type="button" className={`${pill} inline-flex min-h-8 items-center gap-1.5 disabled:cursor-default disabled:opacity-50`}
            onClick={() => void reset()} disabled={resetting || !sensors.length}>
            <RotateCcw size={13} aria-hidden="true" />Reset Min/Max
          </button>
        </div>
        <FilterPills label="Hardware group" choices={sensorGroups} value={group} onChange={(choice) => {
          if (sensorId) setQuery("");
          setGroup(choice);
        }} />
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[var(--radius-sm)] bg-[var(--bg-inset)]">
        <div ref={scroll} role="table" aria-label="Hardware sensors" aria-rowcount={rows.length + 1} tabIndex={0}
          className="min-h-0 flex-1 overflow-auto focus-visible:outline-none focus-visible:shadow-[inset_0_0_0_2px_rgba(108,184,216,0.25)]">
          <div className="min-w-[540px]">
            <div role="rowgroup" className="sticky top-0 z-10 bg-[var(--bg-card)]">
              <div role="row" aria-rowindex={1} className={`${columnLayout} border-b border-[var(--border-hairline)] text-xs text-[var(--text-muted)]`} style={{ height: rowHeight }}>
                {["Sensor", "Current", "Min", "Max", "Unit", "History"].map((heading, index) =>
                  <span key={heading} role="columnheader" className={index >= 1 && index <= 3 ? "text-right" : index > 3 ? "text-center" : ""}>{heading}</span>)}
              </div>
            </div>
            <div role="rowgroup" className="relative" style={{ height: list.getTotalSize() }}>
              {list.getVirtualItems().map((item) => {
                const row = rows[item.index];
                const style = { height: rowHeight, transform: `translateY(${item.start - rowHeight}px)` };
                if (!("sensor" in row)) return (
                  <div role="row" aria-rowindex={item.index + 2} key={item.key} style={style}
                    className="absolute inset-x-0 top-0 flex items-center border-y border-[var(--border-hairline)] bg-[var(--bg-card)] px-3">
                    <span role="rowheader" aria-colspan={6} className="min-w-0 truncate text-xs font-medium text-[var(--text-secondary)]"
                      title={`${row.group} · ${row.name}`}>
                      <span className="mr-2 text-[var(--sky)]">{row.group}</span>{row.name}
                    </span>
                  </div>
                );
                const { sensor } = row;
                const isPinned = pinned.includes(sensor.id);
                const pinLabel = isPinned ? `Unpin ${sensor.name}` : `Pin ${sensor.name}`;
                return (
                  <div role="row" aria-rowindex={item.index + 2} aria-current={sensorId === sensor.id ? "true" : undefined} key={item.key} style={style}
                    className={`${columnLayout} absolute inset-x-0 top-0 border-b border-[var(--border-hairline)] text-xs hover:bg-[var(--bg-card-hover)] ${sensorId === sensor.id ? "bg-[var(--bg-card-hover)]" : ""}`}>
                    <span role="rowheader" className="flex min-w-0 items-center gap-1.5">
                      <button type="button" className="sensor-pin" aria-label={pinLabel} aria-pressed={isPinned}
                        disabled={!isPinned && pinned.length >= 4} title={!isPinned && pinned.length >= 4 ? "Four sensors pinned" : pinLabel}
                        onClick={() => togglePin(sensor.id)}>
                        <Pin size={13} fill={isPinned ? "currentColor" : "none"} aria-hidden="true" />
                      </button>
                      <span className="truncate" title={sensor.name}>{sensor.name}</span>
                    </span>
                    <span role="cell" className="text-right"><TelemetryValue value={sensor.value} digits={2} unavailable="This hardware sensor did not report a reading." /></span>
                    <span role="cell" className="text-right text-[var(--text-muted)]"><TelemetryValue value={sensor.min} digits={2} /></span>
                    <span role="cell" className="text-right text-[var(--text-muted)]"><TelemetryValue value={sensor.max} digits={2} /></span>
                    <span role="cell" className="num text-center text-[var(--text-muted)]">{sensor.unit || "—"}</span>
                    <div role="cell" className="min-w-0 px-1">
                      <SensorSparkline id={sensor.id} name={sensor.name} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          {!rows.length && <p className="px-3 py-5 text-xs text-[var(--text-muted)]">
            {!live ? "Waiting for hardware telemetry." : sensors.length ? "No sensors match the filters." : "No hardware sensors reported."}
          </p>}
        </div>
      </div>

      <div className="card-foot mt-2 min-h-8 shrink-0 gap-x-3 border-0">
        <span><span className="num">{formatCount(count)}</span> of <span className="num">{formatCount(sensors.length)}</span> sensors</span>
        <p role="status" className={notice?.failed ? "text-[var(--rose)]" : ""}>{notice?.text}</p>
      </div>
    </div>
  );
}

function SignedDrivers() {
  const drivers = useStaticSystemInfo()?.drivers;
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("All");
  const [sort, setSort] = useState<{ key: DriverColumn; ascending: boolean }>({ key: "deviceName", ascending: true });
  const [notice, setNotice] = useState<{ text: string; failed?: boolean }>();
  const scroll = useRef<HTMLDivElement>(null);

  const results = useMemo(() => {
    const tokens = searchTokens(query);
    const filtered = (drivers ?? []).filter((driver) =>
      driverClassMatches(category, driver.deviceClass)
      && matches(tokens, `${driver.deviceName} ${driver.deviceClass} ${driver.provider} ${driver.version} ${driver.date}`),
    );
    const direction = sort.ascending ? 1 : -1;
    filtered.sort((a, b) => direction * sortNames.compare(a[sort.key], b[sort.key]));
    return filtered;
  }, [drivers, query, category, sort]);

  const list = useVirtualizer({
    count: results.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => rowHeight,
    getItemKey: (index) => `${results[index].deviceName}-${results[index].version}-${index}`,
    scrollMargin: rowHeight,
    overscan: 8,
  });

  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [query, category, sort]);

  async function copy(driver: DriverInfo) {
    try {
      await navigator.clipboard.writeText(driver.version);
      setNotice({ text: `Copied ${driver.deviceName} driver version.` });
    } catch {
      setNotice({ text: "Clipboard unavailable. Select the version text to copy it.", failed: true });
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mb-3 grid shrink-0 gap-2">
        <SearchInput label="Search drivers" query={query} onChange={setQuery} />
        <FilterPills label="Driver class" choices={driverClasses} value={category} onChange={setCategory} />
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[var(--radius-sm)] bg-[var(--bg-inset)]">
        <div ref={scroll} role="table" aria-label="Signed drivers" aria-rowcount={results.length + 1} tabIndex={0}
          className="min-h-0 flex-1 overflow-auto focus-visible:outline-none focus-visible:shadow-[inset_0_0_0_2px_rgba(108,184,216,0.25)]">
          <div className="min-w-[600px]">
            <div role="rowgroup" className="sticky top-0 z-10 bg-[var(--bg-card)]">
              <div role="row" aria-rowindex={1} className={`${driverColumnLayout} border-b border-[var(--border-hairline)] text-xs text-[var(--text-muted)]`} style={{ height: rowHeight }}>
                {driverColumns.map(({ key, label }) => (
                  <span key={key} role="columnheader"
                    aria-sort={sort.key === key ? (sort.ascending ? "ascending" : "descending") : undefined}>
                    <button className="cursor-pointer font-medium hover:text-[var(--text-primary)]" type="button" onClick={() => setSort({
                      key, ascending: sort.key === key ? !sort.ascending : true,
                    })}>
                      {label}{sort.key === key && <span aria-hidden="true">{sort.ascending ? " ↑" : " ↓"}</span>}
                    </button>
                  </span>
                ))}
              </div>
            </div>
            <div role="rowgroup" className="relative" style={{ height: list.getTotalSize() }}>
              {list.getVirtualItems().map((item) => {
                const driver = results[item.index];
                const style = { height: rowHeight, transform: `translateY(${item.start - rowHeight}px)` };
                return (
                  <div role="row" aria-rowindex={item.index + 2} key={item.key} style={style}
                    className={`${driverColumnLayout} absolute inset-x-0 top-0 border-b border-[var(--border-hairline)] text-xs hover:bg-[var(--bg-card-hover)]`}>
                    <span role="rowheader" className="truncate font-medium" title={driver.deviceName}>{driver.deviceName}</span>
                    <span role="cell" className="truncate text-[var(--text-secondary)]" title={driver.deviceClass}>{driver.deviceClass}</span>
                    <span role="cell" className="truncate text-[var(--text-secondary)]" title={driver.provider}>{driver.provider}</span>
                    <span role="cell" className="num flex min-w-0 items-center gap-1.5">
                      <span className="truncate" title={driver.version || undefined}>{driver.version || "—"}</span>
                      {driver.version && (
                        <button type="button" aria-label={`Copy ${driver.deviceName} driver version`} title="Copy driver version"
                          className="shrink-0 cursor-pointer rounded-sm p-1 text-[var(--text-muted)] hover:text-[var(--sky)]" onClick={() => void copy(driver)}>
                          <Copy size={13} aria-hidden="true" />
                        </button>
                      )}
                    </span>
                    <span role="cell" className="num whitespace-nowrap text-[var(--text-muted)]">{driver.date || "—"}</span>
                  </div>
                );
              })}
            </div>
          </div>
          {!results.length && <p className="px-3 py-5 text-xs text-[var(--text-muted)]">
            {!drivers ? "Waiting for driver inventory." : drivers.length ? "No drivers match the filters." : "No drivers reported."}
          </p>}
        </div>
      </div>

      <div className="card-foot mt-2 min-h-8 shrink-0 gap-x-3 border-0">
        <span><span className="num">{formatCount(results.length)}</span> of <span className="num">{formatCount(drivers?.length ?? 0)}</span> drivers</span>
        <p role="status" className={notice?.failed ? "text-[var(--rose)]" : ""}>{notice?.text}</p>
      </div>
    </div>
  );
}

export default function SensorsPage() {
  const [drivers, setDrivers] = useState(false);
  const sensorId = useUiStore((state) => state.sensorId);
  const showDrivers = drivers && !sensorId;

  useEffect(() => {
    void setActiveView("sensors").catch(() => {});
    return () => {
      const next = useUiStore.getState().lastActiveRoute;
      if (next !== "sensors") void setActiveView(next).catch(() => {});
    };
  }, []);

  useLayoutEffect(() => {
    if (sensorId) setDrivers(false);
  }, [sensorId]);

  return (
    <section className="card span-12 sensors-shell" aria-label="Sensors and drivers">
      <div role="group" aria-label="Sensor and driver views" className="mb-3 flex shrink-0 flex-wrap gap-2">
        <button type="button" className={`${pill} min-h-8`} aria-pressed={!showDrivers} onClick={() => setDrivers(false)}>Hardware Sensors</button>
        <button type="button" className={`${pill} min-h-8`} aria-pressed={showDrivers} onClick={() => {
          if (sensorId) useUiStore.getState().setSensorQuery("");
          setDrivers(true);
        }}>Signed Drivers</button>
      </div>
      {showDrivers ? <SignedDrivers /> : <HardwareSensors />}
    </section>
  );
}
