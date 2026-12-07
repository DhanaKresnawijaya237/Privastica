import { useState } from "react";
import {
  CircuitBoard,
  Cpu,
  HardDrive,
  LayoutGrid,
  MemoryStick,
  Monitor,
  Settings,
  Thermometer,
} from "lucide-react";
import iconUrl from "../../../assets/icon.svg";
import { useNetworkList, useTelemetryStore } from "../../stores/telemetryStore";
import { routes, useUiStore, type Route } from "../../stores/uiStore";
import { DASH, formatBinaryMb, formatBitrate, formatByteRate, formatPercent, formatTemp } from "../../utils/format";
import { SettingsDialog } from "./SettingsDialog";

const icons = {
  overview: LayoutGrid,
  cpu: Cpu,
  gpu: CircuitBoard,
  memory: MemoryStick,
  storage: HardDrive,
  "network-display": Monitor,
  sensors: Thermometer,
};

export const routeKeys = Object.keys(routes) as Route[];

function LiveSummary() {
  const cpu = useTelemetryStore((state) => state.latest?.cpu.totalUsagePct);
  const temp = useTelemetryStore((state) => state.latest?.cpu.packageTempC);
  const used = useTelemetryStore((state) => state.latest?.memory.usedMb);
  const total = useTelemetryStore((state) => state.latest?.memory.totalMb);
  const hasLatest = useTelemetryStore((state) => state.latest !== null);
  const adapters = useNetworkList();
  const networkUnitMode = useUiStore((state) => state.networkUnitMode);

  let netRx: number | null = null;
  if (hasLatest) {
    let sum = 0;
    for (let i = 0; i < adapters.length; i++) sum += adapters[i].rxBytesPerSec;
    netRx = sum;
  }

  const ramText = used == null || total == null
    ? DASH
    : `${(used / 1024).toFixed(1)} / ${formatBinaryMb(total, 0)}`;
  const netText = networkUnitMode === "byterate" ? formatByteRate(netRx, 1) : formatBitrate(netRx, 1);

  return (
    <div className="rail-summary">
      <p className="rail-summary-title">Live Summary</p>
      <dl className="rail-metrics">
        <div className="rail-row">
          <dt className="rail-row-label">CPU</dt>
          <dd className="rail-row-val num val-sky">{formatPercent(cpu, 1)}</dd>
        </div>
        <div className="rail-row">
          <dt className="rail-row-label">RAM</dt>
          <dd className="rail-row-val num">{ramText}</dd>
        </div>
        <div className="rail-row">
          <dt className="rail-row-label">Temp</dt>
          <dd className="rail-row-val num val-emerald">{formatTemp(temp, 1)}</dd>
        </div>
        <div className="rail-row">
          <dt className="rail-row-label">Net</dt>
          <dd className="rail-row-val num">{netText}</dd>
        </div>
      </dl>
    </div>
  );
}

export function NavigationRail() {
  const route = useUiStore((state) => state.lastActiveRoute);
  const setRoute = useUiStore((state) => state.setRoute);
  const toggleSidebar = useUiStore((state) => state.toggleSidebar);
  const collapsed = useUiStore((state) => state.sidebarCollapsed);
  const [settingsOpen, setSettingsOpen] = useState(false);

  return (
    <aside className="rail">
      <div>
        <button
          className="brand"
          type="button"
          aria-label={collapsed ? "Expand navigation" : "Collapse navigation"}
          title={collapsed ? "Expand navigation" : "Collapse navigation"}
          aria-expanded={!collapsed}
          onClick={toggleSidebar}
        >
          <img width="22" height="22" src={iconUrl} alt="" />
          <span className="brand-name">Privastica</span>
        </button>
        <nav aria-label="Primary navigation">
          <ul className="nav-list">
            {routeKeys.map((key) => {
              const Icon = icons[key];
              return (
                <li key={key}>
                  <button
                    className={`nav-btn${key === route ? " active" : ""}`}
                    type="button"
                    aria-label={routes[key]}
                    title={routes[key]}
                    aria-current={key === route ? "page" : undefined}
                    onClick={() => setRoute(key)}
                  >
                    <Icon size={17} strokeWidth={1.75} aria-hidden="true" />
                    <span>{routes[key]}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>
      </div>
      <div className="rail-footer">
        <LiveSummary />
        <button
          type="button"
          className="nav-btn rail-settings"
          title="Settings"
          aria-label="Settings"
          aria-haspopup="dialog"
          onClick={() => setSettingsOpen(true)}
        >
          <Settings size={17} strokeWidth={1.75} aria-hidden="true" />
          <span>Settings</span>
        </button>
      </div>
      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}
    </aside>
  );
}
