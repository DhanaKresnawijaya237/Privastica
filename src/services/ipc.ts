import { Channel, invoke } from "@tauri-apps/api/core";
import { defaultSettings, type SettingsPatch, type UserSettings } from "../contracts/settings";
import type {
  BloatSummary,
  CachedDriveSummary,
  StorageFilterPreset,
  StorageGroupBy,
  StorageScanEvent,
  StorageSearchResponse,
  StorageSubtreeResponse,
} from "../contracts/storage";
import type { StaticSystemInfo } from "../contracts/system";
import type { TelemetryFrame } from "../contracts/telemetry";
import * as mock from "./mockProvider";

export const useMock = import.meta.env.VITE_USE_MOCK === "true";

const mockSettingsKey = "privastica-mock-settings";

export async function getSettings(): Promise<UserSettings> {
  if (!useMock) return invoke("get_settings");
  try {
    return { ...defaultSettings, ...JSON.parse(localStorage.getItem(mockSettingsKey) ?? "{}") };
  } catch {
    return { ...defaultSettings };
  }
}

export async function updateSettings(patch: SettingsPatch): Promise<UserSettings> {
  if (!useMock) return invoke("update_settings", { patch });
  const settings = { ...await getSettings(), ...patch };
  localStorage.setItem(mockSettingsKey, JSON.stringify(settings));
  if (patch.pollingIntervalMs !== undefined) mock.setTelemetryInterval(patch.pollingIntervalMs);
  return settings;
}

export async function getStaticSystemInfo(): Promise<StaticSystemInfo> {
  if (useMock) return mock.getStaticSystemInfo();
  return invoke("get_static_system_info");
}

export async function startTelemetryStream(
  intervalMs: number,
  onEvent: (frame: TelemetryFrame) => void,
): Promise<() => void> {
  if (useMock) return mock.startTelemetryStream(intervalMs, onEvent);

  const channel = new Channel(onEvent);
  await invoke("start_telemetry_stream", { intervalMs, onEvent: channel });
  return () => { channel.onmessage = () => {}; };
}

export async function setTelemetryInterval(intervalMs: number): Promise<void> {
  if (useMock) return mock.setTelemetryInterval(intervalMs);
  return invoke("set_telemetry_interval", { intervalMs });
}

export async function setActiveView(route: string): Promise<void> {
  if (!useMock) await invoke("set_active_view", { route });
}

export async function setSensorsRequested(requested: boolean): Promise<void> {
  if (!useMock) await invoke("set_sensors_requested", { requested });
}

export async function resetSensorMinmax(): Promise<void> {
  if (useMock) return mock.resetSensorMinmax();
  return invoke("reset_sensor_minmax");
}

export interface ScanDriveOptions {
  forceFull?: boolean;
}

export interface StorageSubtreeOptions {
  maxNodes?: number;
  groupBy?: StorageGroupBy;
  filterPreset?: StorageFilterPreset;
}

export async function scanDrive(
  drive: string,
  onEvent: (event: StorageScanEvent) => void,
  options?: ScanDriveOptions,
): Promise<void> {
  if (useMock) return mock.scanDrive(drive, onEvent, options?.forceFull);
  return invoke("scan_drive", {
    drive,
    forceFull: options?.forceFull,
    onEvent: new Channel(onEvent),
  });
}

export async function cancelScan(drive: string): Promise<void> {
  if (useMock) return mock.cancelScan(drive);
  return invoke("cancel_scan", { drive });
}

export async function evictDriveIndex(drive: string): Promise<void> {
  if (useMock) return mock.evictDriveIndex(drive);
  return invoke("evict_drive_index", { drive });
}

export async function listCachedDrives(): Promise<CachedDriveSummary[]> {
  if (useMock) return mock.listCachedDrives();
  return invoke("list_cached_drives");
}

export async function loadCachedDrive(drive: string): Promise<CachedDriveSummary> {
  if (useMock) return mock.loadCachedDrive(drive);
  return invoke("load_cached_drive", { drive });
}

export async function rescanFolder(drive: string, nodeId: number): Promise<StorageSubtreeResponse> {
  if (useMock) return mock.rescanFolder(drive, nodeId);
  return invoke("rescan_folder", { drive, nodeId });
}

export async function getStorageSubtree(
  drive: string,
  nodeId: number,
  maxDepth = 2,
  minRatio = 0.003,
  options?: StorageSubtreeOptions,
): Promise<StorageSubtreeResponse> {
  if (useMock) {
    return mock.getStorageSubtree(drive, nodeId, maxDepth, minRatio, options);
  }
  return invoke("get_storage_subtree", {
    drive,
    nodeId,
    maxDepth,
    minRatio,
    maxNodes: options?.maxNodes,
    groupBy: options?.groupBy,
    filterPreset: options?.filterPreset,
  });
}

export async function getBloatSummary(drive: string): Promise<BloatSummary> {
  if (useMock) return mock.getBloatSummary(drive);
  return invoke("get_bloat_summary", { drive });
}

export async function searchStorage(
  drive: string,
  rootId: number,
  query: string,
  limit = 50,
): Promise<StorageSearchResponse> {
  if (useMock) return mock.searchStorage(drive, rootId, query, limit);
  return invoke("search_storage", { drive, rootId, query, limit });
}

export async function revealInExplorer(path: string): Promise<void> {
  if (useMock) return mock.revealInExplorer(path);
  return invoke("reveal_in_explorer", { path });
}

export async function moveToRecycleBin(drive: string, nodeId: number): Promise<StorageSubtreeResponse> {
  if (useMock) return mock.moveToRecycleBin(drive, nodeId);
  return invoke("move_to_recycle_bin", { drive, nodeId });
}

export async function moveManyToRecycleBin(
  drive: string,
  nodeIds: number[],
): Promise<StorageSubtreeResponse> {
  if (useMock) return mock.moveManyToRecycleBin(drive, nodeIds);
  return invoke("move_many_to_recycle_bin", { drive, nodeIds });
}

export async function relaunchAsAdmin(): Promise<void> {
  if (useMock) return mock.relaunchAsAdmin();
  return invoke("relaunch_as_admin");
}
