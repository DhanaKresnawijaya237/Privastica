import type { PollingInterval, Route } from "../stores/uiStore";

export type OverviewRow = "processors" | "system" | "network";

export const defaultOverviewRowOrder: OverviewRow[] = [
  "processors",
  "system",
  "network",
];

export interface UserSettings {
  pollingIntervalMs: PollingInterval;
  lastActiveRoute: Route;
  minimizeToTrayOnClose: boolean;
  launchOnStartup: boolean;
  autoElevate?: boolean;
  pinnedSensorIds: string[];
  alwaysTrackFps?: boolean;
  selectedGpuId?: string | null;
  overviewRowOrder?: OverviewRow[];
  overlayEnabled: boolean;
  overlayPosition: { x: number; y: number } | null;
  overlayOpacity: number;
}

export type SettingsPatch = Partial<Omit<UserSettings, "overlayPosition">>;

export const defaultSettings: UserSettings = {
  pollingIntervalMs: 1000,
  lastActiveRoute: "overview",
  minimizeToTrayOnClose: true,
  launchOnStartup: false,
  autoElevate: true,
  pinnedSensorIds: [],
  alwaysTrackFps: false,
  selectedGpuId: null,
  overviewRowOrder: defaultOverviewRowOrder,
  overlayEnabled: false,
  overlayPosition: null,
  overlayOpacity: 0.9,
};
