export interface StaticSystemInfo {
  capabilities: Capabilities;
  osVersion: string;
  cpuModel: string;
  memoryModules: MemoryModule[];
  displays: DisplayInfo[];
  drives: DriveInfo[];
  drivers: DriverInfo[];
}

export interface Capabilities {
  isElevated: boolean;
  pawnIoInstalled: boolean;
  lhmConnected: boolean;
  presentMonAvailable: boolean;
  mftScanAvailable: boolean;
}

export interface MemoryModule {
  slot: string;
  capacityMb: number;
  speedMhz: number;
  manufacturer: string;
}

export interface DisplayInfo {
  id: string;
  name: string;
  width: number;
  height: number;
  refreshRateHz: number;
  hdrEnabled: boolean;
  bitsPerColor: number;
  isPrimary: boolean;
}

export interface DriveInfo {
  id: string;
  model: string;
  mountPoint: string;
  fileSystem: string;
  totalBytes: number;
  freeBytes: number;
  smartHealthPct: number | null;
  smartStatus: SmartStatus;
}

export type SmartStatus = "Healthy" | "Warning" | "Critical" | "Unknown";

export interface DriverInfo {
  deviceName: string;
  deviceClass: string;
  version: string;
  date: string;
  provider: string;
}
