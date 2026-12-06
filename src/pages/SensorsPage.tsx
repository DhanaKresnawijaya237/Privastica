import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Copy, Pin, RotateCcw, Search } from "lucide-react";
import { UPlotSparkline } from "../components/charts/UPlotSparkline";
import type { DriverInfo } from "../contracts/system";
import type { SensorReading } from "../contracts/telemetry";
import { resetSensorMinmax } from "../services/ipc";
import { useSensorsList, useStaticSystemInfo, useTelemetryStore } from "../stores/telemetryStore";
import { useUiStore } from "../stores/uiStore";
import { TelemetryValue } from "./CpuGpuPage";

const pill = "status-tag cursor-pointer hover:border-[var(--border-hover)] aria-pressed:border-[var(--sky)] aria-pressed:text-[var(--sky)]";
const select = "status-tag cursor-pointer bg-[var(--bg-inset)] text-[var(--text-secondary)]";
const sensorGroups = ["All", "CPU", "GPU", "Motherboard", "Storage", "Network"];
const sensorTypes = [
  ["All", "All types"], ["Temperature", "Temp"], ["Clock", "Clock"], ["Power", "Power"],
  ["Fan", "Fan"], ["Voltage", "Voltage"], ["Load", "Load"], ["Data", "Data"], ["Throughput", "Throughput"], ["Other", "Other"],
];
const driverClasses = ["All", "Display", "Net", "Media", "Storage"];
const columnLayout = "grid grid-cols-[minmax(0,1fr)_repeat(3,76px)_54px_74px] items-center gap-x-2 px-3";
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

    const key = JSON.stringify([sensor.hardwareGroup, sensor.hardwareName]);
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
    <label className="flex min-h-8 min-w-0 grow items-center gap-2 rounded-[var(--radius-pill)] border border-[var(--border-hairline)] bg-[var(--bg-inset)] px-3 text-[var(--text-muted)] focus-within:border-[var(--sky)]">
      <Search aria-hidden="true" size={15} className="shrink-0" />
      <input aria-label={label} type="search" placeholder={label} className="w-full min-w-0 py-1 text-xs text-[var(--text-primary)] outline-none"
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
  const { rows, count } = getSensorRows(sensors, query, group, type, sensorId);
  const list = useVirtualizer({
    count: rows.length, getScrollElement: () => scroll.current, estimateSize: () => rowHeight,
    getItemKey: (index) => rows[index].key, scrollMargin: rowHeight, overscan: 6,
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
    <div>
      <div className="sticky top-[58px] z-10 -mx-2 mb-3 grid gap-2 rounded-[var(--radius-sm)] bg-[var(--bg-card)] p-2">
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

      <div className="overflow-hidden rounded-[var(--radius-sm)] border border-[var(--border-hairline)] bg-[var(--bg-inset)]">
        <div ref={scroll} role="table" aria-label="Hardware sensors" aria-rowcount={rows.length + 1} tabIndex={0}
          className="overflow-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--sky)]"
          style={{ height: `min(${(rows.length + 1) * rowHeight}px, clamp(280px, calc(100vh - 306px), 720px))` }}>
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
                      <UPlotSparkline label={`${sensor.name} history`} height={19}
                        series={[{ metric: ["sensor", sensor.id], label: sensor.name, fill: false }]} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
        {!rows.length && <p className="px-3 py-5 text-xs text-[var(--text-muted)]">
          {!live ? "Waiting for hardware telemetry." : sensors.length ? "No sensors match the filters." : "No hardware sensors reported."}
        </p>}
      </div>
      <div className="card-foot mt-2 min-h-8 gap-x-3 border-0">
        <span><span className="num">{count}</span> of <span className="num">{sensors.length}</span> sensors</span>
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
  const tokens = searchTokens(query);
  const results = (drivers ?? []).filter((driver) => driverClassMatches(category, driver.deviceClass)
    && matches(tokens, Object.values(driver).join(" ")));
  results.sort((a, b) => {
    const direction = sort.ascending ? 1 : -1;
    return direction * sortNames.compare(a[sort.key], b[sort.key]);
  });

  async function copy(driver: DriverInfo) {
    try {
      await navigator.clipboard.writeText(driver.version);
      setNotice({ text: `Copied ${driver.deviceName} driver version.` });
    } catch {
      setNotice({ text: "Clipboard unavailable. Select the version text to copy it.", failed: true });
    }
  }

  return (
    <div>
      <div className="mb-3 grid gap-2">
        <SearchInput label="Search drivers" query={query} onChange={setQuery} />
        <FilterPills label="Driver class" choices={driverClasses} value={category} onChange={setCategory} />
      </div>
      <div className="overflow-auto rounded-[var(--radius-sm)] border border-[var(--border-hairline)] bg-[var(--bg-inset)]">
        <table aria-label="Signed drivers" className="w-full min-w-[560px] text-left text-xs">
          <thead className="bg-[var(--bg-card)] text-[var(--text-muted)]">
            <tr>
              {driverColumns.map(({ key, label }) => (
                <th key={key} scope="col" className="p-2 font-medium"
                  aria-sort={sort.key === key ? sort.ascending ? "ascending" : "descending" : undefined}>
                  <button className="cursor-pointer hover:text-[var(--text-primary)]" type="button" onClick={() => setSort({
                    key, ascending: sort.key === key ? !sort.ascending : true,
                  })}>{label}{sort.key === key && <span aria-hidden="true">{sort.ascending ? " ↑" : " ↓"}</span>}</button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {results.map((driver, index) => (
              <tr key={`${driver.deviceName}-${driver.version}-${index}`} className="border-t border-[var(--border-hairline)]">
                <th scope="row" className="p-2 font-medium">{driver.deviceName}</th>
                <td className="p-2">{driver.deviceClass}</td>
                <td className="p-2">{driver.provider}</td>
                <td className="p-2">
                  <span className="num inline-flex items-center gap-2 whitespace-nowrap">
                    {driver.version || "—"}
                    {driver.version && <button type="button" aria-label={`Copy ${driver.deviceName} driver version`} title="Copy driver version"
                      className="cursor-pointer rounded-sm p-1 text-[var(--text-muted)] hover:text-[var(--sky)]" onClick={() => void copy(driver)}>
                      <Copy size={13} aria-hidden="true" />
                    </button>}
                  </span>
                </td>
                <td className="num p-2 whitespace-nowrap">{driver.date || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!results.length && <p className="px-3 py-5 text-xs text-[var(--text-muted)]">
          {!drivers ? "Waiting for driver inventory." : drivers.length ? "No drivers match the filters." : "No drivers reported."}
        </p>}
      </div>
      <div className="card-foot mt-2 min-h-8 gap-x-3 border-0">
        <span><span className="num">{results.length}</span> of <span className="num">{drivers?.length ?? 0}</span> drivers</span>
        <p role="status" className={notice?.failed ? "text-[var(--rose)]" : ""}>{notice?.text}</p>
      </div>
    </div>
  );
}

export default function SensorsPage() {
  const [drivers, setDrivers] = useState(false);
  const sensorId = useUiStore((state) => state.sensorId);
  const showDrivers = drivers && !sensorId;

  useLayoutEffect(() => {
    if (sensorId) setDrivers(false);
  }, [sensorId]);

  return (
    <section className="card span-12" aria-label="Sensors and drivers">
      <div>
        <div role="group" aria-label="Sensor and driver views" className="mb-3 flex flex-wrap gap-2">
          <button type="button" className={`${pill} min-h-8`} aria-pressed={!showDrivers} onClick={() => setDrivers(false)}>Hardware Sensors</button>
          <button type="button" className={`${pill} min-h-8`} aria-pressed={showDrivers} onClick={() => {
            if (sensorId) useUiStore.getState().setSensorQuery("");
            setDrivers(true);
          }}>Signed Drivers</button>
        </div>
        {showDrivers ? <SignedDrivers /> : <HardwareSensors />}
      </div>
    </section>
  );
}
