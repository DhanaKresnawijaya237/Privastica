import { create } from "zustand";

export const routes = {
  overview: "Overview",
  "cpu-gpu": "CPU & GPU",
  memory: "Memory",
  storage: "Storage",
  "network-display": "Network & Display",
  sensors: "Sensors",
} as const;

export type Route = keyof typeof routes;
export type PollingInterval = 500 | 1000 | 2000;

interface UiState {
  route: Route;
  pollingInterval: PollingInterval;
  searchOpen: boolean;
  sidebarCollapsed: boolean;
  sensorQuery: string;
  sensorId: string | null;
  setRoute: (route: Route) => void;
  setPollingInterval: (interval: PollingInterval) => void;
  setSearchOpen: (open: boolean) => void;
  toggleSidebar: () => void;
  setSensorQuery: (query: string) => void;
  openSensor: (id: string, name: string) => void;
}

export const useUiStore = create<UiState>((set) => ({
  route: "overview",
  pollingInterval: 1000,
  searchOpen: false,
  sidebarCollapsed: false,
  sensorQuery: "",
  sensorId: null,
  setRoute: (route) => set({ route, searchOpen: false }),
  setPollingInterval: (pollingInterval) => set({ pollingInterval }),
  setSearchOpen: (searchOpen) => set({ searchOpen }),
  toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
  setSensorQuery: (sensorQuery) => set({ sensorQuery, sensorId: null }),
  openSensor: (sensorId, sensorQuery) => set({ route: "sensors", searchOpen: false, sensorId, sensorQuery }),
}));
