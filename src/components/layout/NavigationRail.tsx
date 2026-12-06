import { Cpu, HardDrive, LayoutGrid, MemoryStick, Monitor, Thermometer } from "lucide-react";
import { useTelemetryStore } from "../../stores/telemetryStore";
import { routes, useUiStore, type Route } from "../../stores/uiStore";

const icons = {
  overview: LayoutGrid,
  "cpu-gpu": Cpu,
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
  const net = useTelemetryStore((state) => state.latest?.network.reduce((sum, device) => sum + device.rxBytesPerSec, 0));
  return (
    <div className="rail-summary">
      <p className="rail-summary-title">Live Summary</p>
      <dl className="rail-metrics">
        <div className="rail-row"><dt className="rail-row-label">CPU</dt><dd className="rail-row-val num val-sky">{cpu == null ? "—" : `${cpu.toFixed(1)}%`}</dd></div>
        <div className="rail-row"><dt className="rail-row-label">RAM</dt><dd className="rail-row-val num">{used == null || total == null ? "—" : `${(used / 1024).toFixed(1)} / ${(total / 1024).toFixed(0)} GB`}</dd></div>
        <div className="rail-row"><dt className="rail-row-label">Temp</dt><dd className="rail-row-val num val-emerald">{temp == null ? "—" : `${temp.toFixed(1)}°C`}</dd></div>
        <div className="rail-row"><dt className="rail-row-label">Net</dt><dd className="rail-row-val num">{net == null ? "—" : `${(net / 1_000_000).toFixed(1)} MB/s`}</dd></div>
      </dl>
    </div>
  );
}

export function NavigationRail() {
  const route = useUiStore((state) => state.route);
  const setRoute = useUiStore((state) => state.setRoute);
  const toggleSidebar = useUiStore((state) => state.toggleSidebar);
  const collapsed = useUiStore((state) => state.sidebarCollapsed);

  return (
    <aside className="rail">
      <div>
        <button className="brand" type="button" aria-label={collapsed ? "Expand navigation" : "Collapse navigation"}
          aria-expanded={!collapsed} onClick={toggleSidebar}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M12 2L4 12L12 22M12 2L20 12L12 22" stroke="var(--sky)" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
            <rect x="10" y="10" width="4" height="4" fill="var(--emerald)" />
          </svg>
          <span className="brand-name">Privastica</span>
        </button>
        <nav aria-label="Primary navigation">
          <ul className="nav-list">
            {routeKeys.map((key) => {
              const Icon = icons[key];
              return (
                <li key={key}>
                  <button className={`nav-btn${key === route ? " active" : ""}`} type="button" aria-label={routes[key]}
                    title={routes[key]} aria-current={key === route ? "page" : undefined} onClick={() => setRoute(key)}>
                    <Icon size={17} strokeWidth={1.75} aria-hidden="true" />
                    <span>{routes[key]}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>
      </div>
      <LiveSummary />
    </aside>
  );
}
