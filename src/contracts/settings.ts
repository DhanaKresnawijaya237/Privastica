import type { PollingInterval, Route } from "../stores/uiStore";

export interface UserSettings {
  pollingIntervalMs: PollingInterval;
  lastActiveRoute: Route;
  minimizeToTrayOnClose: boolean;
  launchOnStartup: boolean;
  pinnedSensorIds: string[];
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
  pinnedSensorIds: [],
  overlayEnabled: false,
  overlayPosition: null,
  overlayOpacity: 0.9,
};
