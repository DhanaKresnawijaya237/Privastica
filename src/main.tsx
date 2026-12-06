import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import CpuGpuPage from "./pages/CpuGpuPage";
import MemoryPage from "./pages/MemoryPage";
import NetworkDisplayPage from "./pages/NetworkDisplayPage";
import OverviewPage from "./pages/OverviewPage";
import SensorsPage from "./pages/SensorsPage";
import StoragePage from "./pages/StoragePage";
import { loadDesktopSettings } from "./stores/uiStore";

const pages = {
  overview: OverviewPage,
  "cpu-gpu": CpuGpuPage,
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
