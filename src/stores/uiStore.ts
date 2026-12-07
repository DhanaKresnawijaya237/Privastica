import { create } from "zustand";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import {
  defaultOverviewRowOrder,
  defaultSettings,
  type OverviewRow,
  type SettingsPatch,
  type UserSettings,
} from "../contracts/settings";
import { getSettings, updateSettings, useMock } from "../services/ipc";

export const routes = {
  overview: "Overview",
  cpu: "CPU",
  gpu: "GPU",
  memory: "Memory",
  storage: "Storage",
  "network-display": "Network & Display",
  sensors: "Sensors",
} as const;

export type Route = keyof typeof routes;
export type PollingInterval = 500 | 1000 | 2000;
export type NetworkUnitMode = "bitrate" | "byterate";

export function normalizeOverviewRowOrder(order?: readonly string[] | null): OverviewRow[] {
  const valid = new Set<string>(defaultOverviewRowOrder);
  const out: OverviewRow[] = [];
  if (order) {
    for (const item of order) {
      if (valid.has(item) && !out.includes(item as OverviewRow)) {
        out.push(item as OverviewRow);
      }
    }
  }
  for (const row of defaultOverviewRowOrder) {
    if (!out.includes(row)) out.push(row);
  }
  return out;
}

interface UiState extends UserSettings {
  settingsError: string;
  pollingPaused: boolean;
  searchOpen: boolean;
  sidebarCollapsed: boolean;
  sensorQuery: string;
  sensorId: string | null;
  networkUnitMode: NetworkUnitMode;
  setRoute: (route: Route) => void;
  saveSettings: (patch: SettingsPatch) => Promise<void>;
  togglePinnedSensor: (id: string) => void;
  setSelectedGpuId: (gpuId: string) => void;
  setOverviewRowOrder: (order: OverviewRow[]) => void;
  setSearchOpen: (open: boolean) => void;
  toggleSidebar: () => void;
  setSensorQuery: (query: string) => void;
  openSensor: (id: string, name: string) => void;
  setNetworkUnitMode: (mode: NetworkUnitMode) => void;
}

let writes = Promise.resolve();

function persist(patch: SettingsPatch) {
  const current = writes.then(() => updateSettings(patch));
  writes = current.then(() => {}, () => {});
  return current;
}

function reportError(error: unknown) {
  useUiStore.setState({ settingsError: String(error) });
}

export const useUiStore = create<UiState>((set, get) => ({
  ...defaultSettings,
  settingsError: "",
  pollingPaused: false,
  searchOpen: false,
  sidebarCollapsed: false,
  sensorQuery: "",
  sensorId: null,
  networkUnitMode: "bitrate",
  setRoute: (lastActiveRoute) => {
    set({ lastActiveRoute, searchOpen: false });
    void persist({ lastActiveRoute }).catch(reportError);
  },
  saveSettings: async (patch) => {
    const previous = get();
    const keys = Object.keys(patch) as (keyof SettingsPatch)[];
    set(patch as Partial<UiState>);
    try {
      const saved = await persist(patch);
      set(Object.fromEntries(keys.map((key) => [key, saved[key]])) as Partial<UiState>);
    } catch (error) {
      const rollback: Partial<UiState> = {};
      for (const key of keys) {
        if (get()[key] === patch[key]) {
          (rollback as Record<string, unknown>)[key] = previous[key];
        }
      }
      if (Object.keys(rollback).length) set(rollback);
      throw error;
    }
  },
  togglePinnedSensor: (id) => {
    const previous = get().pinnedSensorIds;
    const pinned = previous.includes(id);
    if (!pinned && previous.length >= 4) return;
    const pinnedSensorIds = pinned ? previous.filter((item) => item !== id) : [...previous, id];
    set({ pinnedSensorIds });
    void persist({ pinnedSensorIds }).catch((error: unknown) => {
      if (get().pinnedSensorIds === pinnedSensorIds) set({ pinnedSensorIds: previous });
      reportError(error);
    });
  },
  setSelectedGpuId: (selectedGpuId) => {
    const previous = get().selectedGpuId ?? null;
    if (previous === selectedGpuId) return;
    set({ selectedGpuId });
    void persist({ selectedGpuId }).catch((error: unknown) => {
      if (get().selectedGpuId === selectedGpuId) set({ selectedGpuId: previous });
      reportError(error);
    });
  },
  setOverviewRowOrder: (order) => {
    const next = normalizeOverviewRowOrder(order);
    const previous = normalizeOverviewRowOrder(get().overviewRowOrder);
    if (next.every((row, index) => row === previous[index])) return;
    set({ overviewRowOrder: next });
    void persist({ overviewRowOrder: next }).catch((error: unknown) => {
      if (get().overviewRowOrder === next) set({ overviewRowOrder: previous });
      reportError(error);
    });
  },
  setSearchOpen: (searchOpen) => set({ searchOpen }),
  toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
  setSensorQuery: (sensorQuery) => set({ sensorQuery, sensorId: null }),
  openSensor: (sensorId, sensorQuery) => {
    set({ sensorId, sensorQuery });
    get().setRoute("sensors");
  },
  setNetworkUnitMode: (networkUnitMode) => set({ networkUnitMode }),
}));

export async function loadDesktopSettings() {
  try {
    if (!useMock) {
      const main = getCurrentWebviewWindow();
      await Promise.all([
        main.listen<boolean>("overlay-visibility", ({ payload }) => useUiStore.setState({ overlayEnabled: payload })),
        main.listen<boolean>("polling-paused", ({ payload }) => useUiStore.setState({ pollingPaused: payload })),
        main.listen<string>("settings-error", ({ payload }) => reportError(payload)),
      ]);
    }
    const settings = await getSettings();
    const rawRoute = settings.lastActiveRoute as string;
    const migratedRoute: Route = rawRoute === "cpu-gpu"
      ? "cpu"
      : Object.prototype.hasOwnProperty.call(routes, rawRoute)
        ? (rawRoute as Route)
        : "overview";
    useUiStore.setState({
      ...settings,
      autoElevate: settings.autoElevate ?? true,
      lastActiveRoute: migratedRoute,
      selectedGpuId: settings.selectedGpuId ?? null,
      overviewRowOrder: normalizeOverviewRowOrder(settings.overviewRowOrder),
    });
  } catch (error) {
    reportError(error);
  }
}
