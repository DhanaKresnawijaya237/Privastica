import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import CpuPage from "./pages/CpuPage";
import GpuPage from "./pages/GpuPage";
import MemoryPage from "./pages/MemoryPage";
import NetworkDisplayPage from "./pages/NetworkDisplayPage";
import OverviewPage from "./pages/OverviewPage";
import SensorsPage from "./pages/SensorsPage";
import StoragePage from "./pages/StoragePage";
import { loadDesktopSettings } from "./stores/uiStore";

const pages = {
  overview: OverviewPage,
  cpu: CpuPage,
  gpu: GpuPage,
  memory: MemoryPage,
  storage: StoragePage,
  "network-display": NetworkDisplayPage,
  sensors: SensorsPage,
};

void loadDesktopSettings().then(() => {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App pages={pages} />
    </StrictMode>,
  );
});
