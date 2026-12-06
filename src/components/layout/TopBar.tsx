import { useState } from "react";
import { Search } from "lucide-react";
import { setTelemetryInterval, useMock } from "../../services/ipc";
import { useTelemetryStore } from "../../stores/telemetryStore";
import { routes, useUiStore, type PollingInterval } from "../../stores/uiStore";

export function TopBar() {
  const route = useUiStore((state) => state.route);
  const interval = useUiStore((state) => state.pollingInterval);
  const setInterval = useUiStore((state) => state.setPollingInterval);
  const setSearchOpen = useUiStore((state) => state.setSearchOpen);
  const error = useTelemetryStore((state) => state.error);
  const live = useTelemetryStore((state) => state.latest !== null);
  const [pollError, setPollError] = useState("");
  const status = error ? "Telemetry unavailable" : useMock ? "Mock Telemetry" : live ? "Live Telemetry" : "Connecting to telemetry";

  return (
    <header className="topbar" data-tauri-drag-region>
      <div className="topbar-left" data-tauri-drag-region>
        <h1 className="page-title" data-tauri-drag-region>{routes[route]}</h1>
        <div className="telemetry-strip" aria-label="Telemetry status">
          <span className={`dot${error || (!live && !useMock) ? " muted-dot" : ""}`} aria-hidden="true" />
          <span>{status}</span>
          <span className="telemetry-sep" aria-hidden="true">·</span>
          <span>Local-only</span>
        </div>
      </div>
      <div className="topbar-right">
        <button className="search-pill" type="button" aria-label="Search hardware metrics" aria-haspopup="dialog"
          aria-keyshortcuts="Control+K" onClick={() => setSearchOpen(true)}>
          <Search size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>Search</span>
          <kbd aria-hidden="true">Ctrl+K</kbd>
        </button>
        <div className="poll-pill">
          <span className="poll-dot" aria-hidden="true" />
          <select className="num" aria-label="Polling interval" value={interval} disabled={!useMock && !live}
            onChange={(event) => {
              const next = Number(event.target.value) as PollingInterval;
              setPollError("");
              void setTelemetryInterval(next).then(() => setInterval(next), (reason: unknown) => setPollError(String(reason)));
            }}>
            <option value="500">500ms polling</option>
            <option value="1000">1s polling</option>
            <option value="2000">2s polling</option>
          </select>
        </div>
        {pollError && <span className="poll-error" role="alert">{pollError}</span>}
      </div>
    </header>
  );
}
