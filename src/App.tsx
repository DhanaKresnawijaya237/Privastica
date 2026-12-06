import { useEffect, type ComponentType } from "react";
import { CapabilityBanner } from "./components/layout/CapabilityBanner";
import { NavigationRail } from "./components/layout/NavigationRail";
import { SearchPalette, useSearchShortcut } from "./components/layout/SearchPalette";
import { TopBar } from "./components/layout/TopBar";
import { connectTelemetry, useTelemetryStore } from "./stores/telemetryStore";
import { useUiStore, type Route } from "./stores/uiStore";
import "./index.css";

interface AppProps {
  pages: Record<Route, ComponentType>;
}

export default function App({ pages }: AppProps) {
  const route = useUiStore((state) => state.lastActiveRoute);
  const collapsed = useUiStore((state) => state.sidebarCollapsed);
  const error = useTelemetryStore((state) => state.error);
  const settingsError = useUiStore((state) => state.settingsError);
  const Page = pages[route];
  useSearchShortcut();

  useEffect(() => connectTelemetry(useUiStore.getState().pollingIntervalMs), []);
  useEffect(() => { window.scrollTo({ top: 0 }); }, [route]);

  return (
    <div className={`app-shell${collapsed ? " rail-collapsed" : ""}`}>
      <NavigationRail />
      <div className="main">
        <TopBar />
        <CapabilityBanner />
        <main className="content">
          {error && <p className="card span-12" role="alert">{error}</p>}
          {settingsError && <p className="card span-12" role="alert">{settingsError}</p>}
          <Page />
        </main>
      </div>
      <SearchPalette />
    </div>
  );
}
