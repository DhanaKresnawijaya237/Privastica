import { Search } from "lucide-react";
import { useMock } from "../../services/ipc";
import { useTelemetryStore } from "../../stores/telemetryStore";
import { routes, useUiStore } from "../../stores/uiStore";

export function TopBar() {
  const route = useUiStore((state) => state.lastActiveRoute);
  const paused = useUiStore((state) => state.pollingPaused);
  const setSearchOpen = useUiStore((state) => state.setSearchOpen);
  const error = useTelemetryStore((state) => state.error);
  const live = useTelemetryStore((state) => state.latest !== null);
  const status = error ? "Telemetry unavailable" : paused ? "Polling paused" : useMock ? "Mock Telemetry" : live ? "Live Telemetry" : "Connecting to telemetry";

  return (
    <header className="topbar" data-tauri-drag-region>
      <div className="topbar-left" data-tauri-drag-region>
        <h1 className="page-title" data-tauri-drag-region>{routes[route]}</h1>
        <div className="telemetry-strip" aria-label="Telemetry status">
          <span className={`dot${error || paused || (!live && !useMock) ? " muted-dot" : ""}`} aria-hidden="true" />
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
      </div>
    </header>
  );
}
