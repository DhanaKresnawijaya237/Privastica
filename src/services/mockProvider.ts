import type { StaticSystemInfo } from "../contracts/system";
import type { SensorReading, TelemetryFrame } from "../contracts/telemetry";
import { getMockDrive } from "./mockStorage";

export {
  cancelScan,
  evictDriveIndex,
  getBloatSummary,
  getStorageSubtree,
  listCachedDrives,
  loadCachedDrive,
  moveManyToRecycleBin,
  moveToRecycleBin,
  rescanFolder,
  revealInExplorer,
  scanDrive,
  searchStorage,
} from "./mockStorage";

const cpuModel = "AMD Ryzen 9 7950X";
const discreteGpu = "NVIDIA GeForce RTX 4070 Ti";
const integratedGpu = "AMD Radeon Graphics";
const motherboard = "AMD X670E";
const driveId = "PhysicalDrive0";
const coreCount = 16;

type SensorBank = [
  label: string,
  type: SensorReading["sensorType"],
  unit: string,
  baseline: number,
  variation: number,
  count: number,
];

function sensorGroup(hardwareGroup: string, hardwareName: string, banks: SensorBank[]) {
  return banks.flatMap(([label, sensorType, unit, baseline, variation, count]) =>
    Array.from({ length: count }, (_, index) => ({
      id: `/${hardwareGroup.toLowerCase()}/${hardwareName.toLowerCase().replace(/ /g, "-")}/${label.toLowerCase().replace(/ /g, "-")}/${index}`,
      hardwareGroup,
      hardwareName,
      sensorType,
      name: count === 1 ? label : `${label} #${index + 1}`,
      unit,
      baseline,
      variation,
    })),
  );
}

const sensorSpecs = [
  ...sensorGroup("CPU", cpuModel, [
    ["Core temperature", "Temperature", "°C", 56, 8, coreCount],
    ["Core thermal headroom", "Temperature", "°C", 39, 8, coreCount],
    ["Core clock", "Clock", "MHz", 4600, 650, coreCount],
    ["Core effective clock", "Clock", "MHz", 3400, 900, coreCount],
    ["Core voltage", "Voltage", "V", 1.18, 0.12, coreCount],
    ["Core power", "Power", "W", 4.8, 2, coreCount],
    ["Core utility", "Load", "%", 48, 24, coreCount],
    ["Core C1 residency", "Load", "%", 24, 8, coreCount],
    ["Thread load", "Load", "%", 41, 32, coreCount * 2],
    ["Thread C0 residency", "Load", "%", 45, 25, coreCount * 2],
    ["Thread C6 residency", "Load", "%", 18, 11, coreCount * 2],
    ["Package temperature", "Temperature", "°C", 67, 6, 1],
    ["Package power", "Power", "W", 105, 28, 1],
  ]),
  ...sensorGroup("GPU", discreteGpu, [
    ["GPU temperature", "Temperature", "°C", 66, 5, 1],
    ["Hot spot", "Temperature", "°C", 78, 6, 1],
    ["Engine load", "Load", "%", 58, 20, 8],
    ["Memory clock", "Clock", "MHz", 1313, 40, 1],
    ["Core clock", "Clock", "MHz", 2700, 135, 1],
    ["Fan", "Fan", "RPM", 1480, 260, 3],
    ["Board power", "Power", "W", 225, 36, 1],
    ["PCIe throughput", "Throughput", "MB/s", 330, 190, 2],
  ]),
  ...sensorGroup("GPU", integratedGpu, [
    ["GPU temperature", "Temperature", "°C", 42, 4, 1],
    ["Engine load", "Load", "%", 8, 6, 6],
    ["Core clock", "Clock", "MHz", 480, 140, 1],
    ["Shared memory", "Data", "MB", 256, 45, 1],
  ]),
  ...sensorGroup("Motherboard", motherboard, [
    ["VRM phase temperature", "Temperature", "°C", 47, 5, 16],
    ["VRM phase power", "Power", "W", 7, 2, 16],
    ["DIMM temperature", "Temperature", "°C", 39, 4, 2],
    ["Chassis fan", "Fan", "RPM", 820, 140, 6],
    ["Voltage rail", "Voltage", "V", 1.1, 0.03, 7],
    ["Chipset temperature", "Temperature", "°C", 51, 5, 2],
    ["12 V rail", "Voltage", "V", 12, 0.15, 1],
    ["5 V rail", "Voltage", "V", 5, 0.08, 1],
    ["3.3 V rail", "Voltage", "V", 3.3, 0.05, 1],
  ]),
  ...sensorGroup("Storage", "Samsung SSD 990 PRO", [
    ["Controller temperature", "Temperature", "°C", 48, 8, 1],
    ["NAND temperature", "Temperature", "°C", 40, 5, 4],
    ["Read rate", "Throughput", "MB/s", 27, 25, 1],
    ["Write rate", "Throughput", "MB/s", 9, 8, 1],
    ["Remaining life", "Other", "%", 98, 0, 1],
  ]),
];

const sensorRanges = new Map<string, { min: number; max: number }>();
const wave = (tick: number, phase = 0) =>
  Math.sin(tick / 3 + phase) * 0.72 + Math.sin(tick / 11 - phase) * 0.28;

function makeFrame(tick: number): TelemetryFrame {
  const load = wave(tick);
  const coreUsagesPct = Array.from({ length: coreCount }, (_, index) =>
    38 + 33 * wave(tick, index * 0.7),
  );
  const usedMb = Math.round(14_600 + load * 340);
  const totalMb = 32_768;
  const currentFps = 141 + 17 * load;
  const avgFrameTimeMs = 1000 / currentFps;
  const sensors: SensorReading[] = sensorSpecs.map(({ baseline, variation, ...sensor }, index) => {
    const value = Math.round((baseline + variation * wave(tick, index * 0.3)) * 100) / 100;
    const previous = sensorRanges.get(sensor.id);
    const range = {
      min: Math.min(previous?.min ?? value, value),
      max: Math.max(previous?.max ?? value, value),
    };
    sensorRanges.set(sensor.id, range);
    return { ...sensor, value, ...range };
  });

  return {
    timestampMs: Date.now(),
    cpu: {
      totalUsagePct: coreUsagesPct.reduce((sum, usage) => sum + usage, 0) / coreCount,
      coreUsagesPct,
      clockMhz: 4600 + 450 * load,
      packageTempC: 67 + 6 * load,
      packagePowerW: 105 + 28 * load,
    },
    gpus: [
      {
        id: "gpu0", name: discreteGpu, usagePct: 76 + 17 * load,
        coreClockMhz: 2700 + 135 * load, memClockMhz: 1313,
        tempC: 66 + 5 * load, hotspotTempC: 78 + 6 * load, powerW: 225 + 36 * load,
        fanRpm: 1480 + 260 * load, fanPct: 47 + 8 * load,
        vramUsedMb: Math.round(7168 + 384 * load), vramTotalMb: 12_288,
      },
      {
        id: "gpu1", name: integratedGpu, usagePct: 8 + 6 * load,
        coreClockMhz: 480 + 140 * load, memClockMhz: null,
        tempC: 42 + 4 * load, hotspotTempC: null, powerW: 8 + 4 * load,
        fanRpm: null, fanPct: null, vramUsedMb: Math.round(256 + 45 * load), vramTotalMb: 1024,
      },
    ],
    memory: {
      usedMb, totalMb, availableMb: totalMb - usedMb, cachedMb: 4200,
      committedMb: usedMb + 6200, swapUsedMb: 512,
    },
    disks: [{
      id: driveId, mountPoints: [getMockDrive().mountPoint],
      readBytesPerSec: Math.round(27_000_000 + 25_000_000 * load),
      writeBytesPerSec: Math.round(9_000_000 + 8_000_000 * load),
      activeTimePct: 25 + 18 * load, tempC: 48 + 8 * load,
    }],
    network: [
      {
        interfaceName: "Ethernet", linkSpeedMbps: 2500, isUp: true,
        rxBytesPerSec: Math.round(1_200_000 + 900_000 * wave(tick, 2)),
        txBytesPerSec: Math.round(210_000 + 120_000 * wave(tick, 1)),
      },
      { interfaceName: "Wi-Fi", linkSpeedMbps: 0, rxBytesPerSec: 0, txBytesPerSec: 0, isUp: false },
    ],
    fps: {
      activeProcess: "Game.exe", currentFps, onePercentLowFps: currentFps * 0.73,
      avgFrameTimeMs, gpuBusyMs: avgFrameTimeMs * (0.81 + 0.07 * load),
    },
    sensors,
  };
}

export function getStaticSystemInfo(): StaticSystemInfo {
  return {
    capabilities: {
      isElevated: false, pawnIoInstalled: true, lhmConnected: true,
      presentMonAvailable: true, mftScanAvailable: false,
    },
    osVersion: "Windows 11 Pro 24H2",
    cpuModel,
    memoryModules: ["A2", "B2"].map((slot) => ({
      slot, capacityMb: 16_384, speedMhz: 6000, manufacturer: "Kingston",
    })),
    displays: [
      {
        id: "display0", name: "Dell G2724D", width: 2560, height: 1440, refreshRateHz: 165,
        hdrEnabled: true, bitsPerColor: 10, isPrimary: true,
      },
      {
        id: "display1", name: "Dell U2720Q", width: 3840, height: 2160, refreshRateHz: 60,
        hdrEnabled: false, bitsPerColor: 8, isPrimary: false,
      },
    ],
    drives: [{ id: driveId, ...getMockDrive() }],
    drivers: [
      { deviceName: discreteGpu, deviceClass: "Display", version: "32.0.15.7283", date: "2025-03-18", provider: "NVIDIA" },
      { deviceName: integratedGpu, deviceClass: "Display", version: "32.0.12033.1030", date: "2025-02-13", provider: "AMD" },
      { deviceName: "Intel I225-V", deviceClass: "Net", version: "2.1.4.3", date: "2024-06-13", provider: "Intel" },
    ],
  };
}

let stream: { tick: () => void; timer: ReturnType<typeof setInterval> } | undefined;

function validateInterval(intervalMs: number) {
  if (!Number.isInteger(intervalMs) || intervalMs < 500 || intervalMs > 2000) {
    throw new Error("Telemetry interval must be an integer between 500 and 2000 ms.");
  }
}

export function startTelemetryStream(
  intervalMs: number,
  onEvent: (frame: TelemetryFrame) => void,
): () => void {
  validateInterval(intervalMs);
  if (stream) clearInterval(stream.timer);
  resetSensorMinmax();
  let sample = 0;
  const tick = () => onEvent(makeFrame(sample++));
  const subscription = { tick, timer: setInterval(tick, intervalMs) };
  stream = subscription;
  return () => {
    if (stream !== subscription) return;
    clearInterval(subscription.timer);
    stream = undefined;
  };
}

export function setTelemetryInterval(intervalMs: number) {
  validateInterval(intervalMs);
  if (stream) {
    clearInterval(stream.timer);
    stream.timer = setInterval(stream.tick, intervalMs);
  }
}

export function resetSensorMinmax() {
  sensorRanges.clear();
}

export function relaunchAsAdmin() {
  throw new Error("Elevation is unavailable in mock mode.");
}
