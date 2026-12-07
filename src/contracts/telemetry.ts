import type { FpsMetrics as FrameTimings } from "./fps";

export interface FpsMetrics extends FrameTimings {
  status?: "active" | "idle" | "no_permission" | "missing_binary" | "paused";
}

export interface TelemetryFrame {
  timestampMs: number;
  cpu: CpuMetrics;
  gpus: GpuMetrics[];
  memory: MemoryMetrics;
  disks: DiskMetrics[];
  network: NetworkMetrics[];
  fps: FpsMetrics;
  sensors: SensorReading[];
}

export interface CpuMetrics {
  totalUsagePct: number;
  coreUsagesPct: number[];
  clockMhz: number;
  packageTempC: number | null;
  packagePowerW: number | null;
}

export interface GpuMetrics {
  id: string;
  name: string;
  usagePct: number;
  coreClockMhz: number | null;
  memClockMhz: number | null;
  tempC: number | null;
  hotspotTempC: number | null;
  powerW: number | null;
  fanRpm: number | null;
  fanPct: number | null;
  vramUsedMb: number;
  vramTotalMb: number;
}

export interface MemoryMetrics {
  usedMb: number;
  totalMb: number;
  availableMb: number;
  cachedMb: number;
  committedMb: number;
  swapUsedMb: number;
}

export interface DiskMetrics {
  id: string;
  mountPoints: string[];
  readBytesPerSec: number;
  writeBytesPerSec: number;
  activeTimePct: number;
  tempC: number | null;
}

export interface NetworkMetrics {
  interfaceName: string;
  linkSpeedMbps: number;
  rxBytesPerSec: number;
  txBytesPerSec: number;
  isUp: boolean;
}

export type SensorType =
  | "Temperature" | "Clock" | "Load" | "Voltage" | "Power"
  | "Fan" | "Data" | "Throughput" | "Other";

export interface SensorReading {
  id: string;
  hardwareGroup: string;
  hardwareName: string;
  sensorType: SensorType;
  name: string;
  value: number;
  min: number;
  max: number;
  unit: string;
}
