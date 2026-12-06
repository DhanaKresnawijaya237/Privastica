import { create } from "zustand";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { defaultSettings, type SettingsPatch, type UserSettings } from "../contracts/settings";
import { getSettings, updateSettings, useMock } from "../services/ipc";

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

interface UiState extends UserSettings {
  settingsError: string;
  pollingPaused: boolean;
  searchOpen: boolean;
  sidebarCollapsed: boolean;
  sensorQuery: string;
  sensorId: string | null;
  setRoute: (route: Route) => void;
  saveSettings: (patch: SettingsPatch) => Promise<void>;
  togglePinnedSensor: (id: string) => void;
  setSearchOpen: (open: boolean) => void;
  toggleSidebar: () => void;
  setSensorQuery: (query: string) => void;
  openSensor: (id: string, name: string) => void;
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
  setRoute: (lastActiveRoute) => {
    set({ lastActiveRoute, searchOpen: false });
    void persist({ lastActiveRoute }).catch(reportError);
  },
  saveSettings: async (patch) => {
    const saved = await persist(patch);
    set(Object.fromEntries(Object.keys(patch).map((key) => [key, saved[key as keyof SettingsPatch]])));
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
  setSearchOpen: (searchOpen) => set({ searchOpen }),
  toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
  setSensorQuery: (sensorQuery) => set({ sensorQuery, sensorId: null }),
  openSensor: (sensorId, sensorQuery) => {
    set({ sensorId, sensorQuery });
    get().setRoute("sensors");
  },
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
    useUiStore.setState({
      ...settings,
      lastActiveRoute: Object.prototype.hasOwnProperty.call(routes, settings.lastActiveRoute)
        ? settings.lastActiveRoute : "overview",
    });
  } catch (error) {
    reportError(error);
  }
}
