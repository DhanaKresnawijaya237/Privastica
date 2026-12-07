import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { StaticSystemInfo } from "../contracts/system";
import type { DiskMetrics, GpuMetrics, NetworkMetrics, SensorReading, TelemetryFrame } from "../contracts/telemetry";
import { getStaticSystemInfo, setActiveView, setSensorsRequested, startTelemetryStream } from "../services/ipc";
import { useUiStore, type PollingInterval, type Route } from "./uiStore";

export const HISTORY_CAPACITY = 120;

const globalMetrics = [
  "cpuUsagePct", "cpuTempC", "cpuClockMhz", "cpuPowerW", "memoryUsedPct",
  "diskReadBytesPerSec", "diskWriteBytesPerSec", "networkRxBytesPerSec", "networkTxBytesPerSec",
  "fps", "frameTimeMs", "gpuBusyMs",
] as const;
const gpuMetrics = ["usagePct", "tempC", "vramUsedMb", "coreClockMhz", "hotspotTempC", "powerW"] as const;
const netMetrics = ["rxBytesPerSec", "txBytesPerSec"] as const;
const diskMetrics = ["readBytesPerSec", "writeBytesPerSec"] as const;

export type HistoryMetric = typeof globalMetrics[number]
  | readonly ["gpu", id: string, typeof gpuMetrics[number]]
  | readonly ["network", interfaceName: string, typeof netMetrics[number]]
  | readonly ["disk", id: string, typeof diskMetrics[number]]
  | readonly ["sensor", id: string];

const ring = () => new Float64Array(HISTORY_CAPACITY).fill(NaN);

function makeRings<K extends string>(keys: readonly K[]) {
  return Object.fromEntries(keys.map((key) => [key, ring()])) as Record<K, Float64Array>;
}

class DeviceHistory<K extends string> {
  private devices = new Map<string, { rings: Record<K, Float64Array>; seen: number }>();

  constructor(private readonly keys: readonly K[]) {}

  write(id: string, data: Record<K, number | null>, sequence: number, index: number) {
    let device = this.devices.get(id);
    if (!device) {
      device = { rings: makeRings(this.keys), seen: sequence };
      this.devices.set(id, device);
    }
    for (const key of this.keys) device.rings[key][index] = data[key] ?? NaN;
    device.seen = sequence;
  }

  clearMissing(sequence: number, index: number) {
    for (const [id, device] of this.devices) {
      if (sequence - device.seen >= HISTORY_CAPACITY) {
        this.devices.delete(id);
      } else if (device.seen !== sequence) {
        for (const key of this.keys) device.rings[key][index] = NaN;
      }
    }
  }

  get(id: string, key: K) {
    return this.devices.get(id)?.rings[key];
  }

  clear() {
    this.devices.clear();
  }
}

const timestamps = ring();
const values = makeRings(globalMetrics);
const gpuHistory = new DeviceHistory(gpuMetrics);
const networkHistory = new DeviceHistory(netMetrics);
const diskHistory = new DeviceHistory(diskMetrics);
const sensorHistory = new DeviceHistory(["value"] as const);
let trackSensorHistory = false;
let sensorHistoryExpiry: ReturnType<typeof setTimeout> | undefined;
let sampleCount = 0;

function setSensorHistoryActive(active: boolean) {
  if (active === trackSensorHistory) return;
  trackSensorHistory = active;
  if (active) {
    clearTimeout(sensorHistoryExpiry);
    sensorHistoryExpiry = undefined;
  } else {
    sensorHistoryExpiry = setTimeout(() => {
      sensorHistory.clear();
      sensorHistoryExpiry = undefined;
    }, 30_000);
  }
}

export const memoryUsedPct = (usedMb: number, totalMb: number) => totalMb > 0 ? usedMb / totalMb * 100 : 0;

function append(frame: TelemetryFrame) {
  const index = sampleCount % HISTORY_CAPACITY;
  timestamps[index] = frame.timestampMs;
  values.cpuUsagePct[index] = frame.cpu.totalUsagePct;
  values.cpuTempC[index] = frame.cpu.packageTempC ?? NaN;
  values.cpuClockMhz[index] = frame.cpu.clockMhz;
  values.cpuPowerW[index] = frame.cpu.packagePowerW ?? NaN;
  values.memoryUsedPct[index] = memoryUsedPct(frame.memory.usedMb, frame.memory.totalMb);
  values.fps[index] = frame.fps.currentFps ?? NaN;
  values.frameTimeMs[index] = frame.fps.avgFrameTimeMs ?? NaN;
  values.gpuBusyMs[index] = frame.fps.gpuBusyMs ?? NaN;

  let read = 0;
  let write = 0;
  let rx = 0;
  let tx = 0;
  for (const disk of frame.disks) {
    read += disk.readBytesPerSec;
    write += disk.writeBytesPerSec;
    diskHistory.write(disk.id, disk, sampleCount, index);
  }
  for (const adapter of frame.network) {
    rx += adapter.rxBytesPerSec;
    tx += adapter.txBytesPerSec;
    if (adapter.isUp || adapter.rxBytesPerSec > 0 || adapter.txBytesPerSec > 0) {
      networkHistory.write(adapter.interfaceName, adapter, sampleCount, index);
    }
  }
  for (const gpu of frame.gpus) gpuHistory.write(gpu.id, gpu, sampleCount, index);
  if (trackSensorHistory) {
    for (const sensor of frame.sensors) sensorHistory.write(sensor.id, sensor, sampleCount, index);
  }
  values.diskReadBytesPerSec[index] = read;
  values.diskWriteBytesPerSec[index] = write;
  values.networkRxBytesPerSec[index] = rx;
  values.networkTxBytesPerSec[index] = tx;

  gpuHistory.clearMissing(sampleCount, index);
  networkHistory.clearMissing(sampleCount, index);
  diskHistory.clearMissing(sampleCount, index);
  if (trackSensorHistory || sensorHistoryExpiry !== undefined) {
    sensorHistory.clearMissing(sampleCount, index);
  }
  sampleCount++;
}

function resolveRing(metric: HistoryMetric) {
  if (typeof metric === "string") return values[metric];
  switch (metric[0]) {
    case "gpu": return gpuHistory.get(metric[1], metric[2]);
    case "network": return networkHistory.get(metric[1], metric[2]);
    case "disk": return diskHistory.get(metric[1], metric[2]);
    case "sensor": return sensorHistory.get(metric[1], "value");
  }
}

export const telemetryHistory = {
  get size() { return Math.min(sampleCount, HISTORY_CAPACITY); },
  copyTimestamps(target: Float64Array, divisor = 1) {
    const length = Math.min(this.size, target.length);
    const start = sampleCount - length;
    for (let i = 0; i < length; i++) target[i] = timestamps[(start + i) % HISTORY_CAPACITY] / divisor;
    return length;
  },
  copyValues(metric: HistoryMetric, target: (number | null)[], multiplier = 1) {
    const source = resolveRing(metric);
    const length = this.size;
    const start = sampleCount - length;
    target.length = length;
    for (let i = 0; i < length; i++) {
      const value = source?.[(start + i) % HISTORY_CAPACITY];
      target[i] = value != null && Number.isFinite(value) ? value * multiplier : null;
    }
  },
};

interface TelemetryState {
  latest: TelemetryFrame | null;
  staticInfo: StaticSystemInfo | null;
  error: string | null;
}

export const useTelemetryStore = create<TelemetryState>(() => ({ latest: null, staticInfo: null, error: null }));

export async function refreshSystemInfo() {
  const staticInfo = await getStaticSystemInfo();
  useTelemetryStore.setState({ staticInfo });
  return staticInfo;
}

function receive(frame: TelemetryFrame) {
  append(frame);
  useTelemetryStore.setState({ latest: frame });
}

let consumers = 0;
let connection: Promise<() => void> | undefined;

export function connectTelemetry(interval: PollingInterval) {
  consumers++;
  if (!connection) {
    const reportError = (error: unknown) => useTelemetryStore.setState({ error: String(error) });
    let route: Route | undefined;
    let searchOpen: boolean | undefined;
    const updateView = (state: ReturnType<typeof useUiStore.getState>) => {
      if (route !== state.lastActiveRoute) {
        route = state.lastActiveRoute;
        setSensorHistoryActive(route === "sensors");
        void setActiveView(route).catch(reportError);
      }
      if (searchOpen !== state.searchOpen) {
        searchOpen = state.searchOpen;
        void setSensorsRequested(searchOpen).catch(reportError);
      }
    };
    const unsubscribe = useUiStore.subscribe(updateView);
    updateView(useUiStore.getState());
    void refreshSystemInfo().catch(reportError);
    connection = startTelemetryStream(interval, receive).catch(reportError).then((dispose) => () => {
      unsubscribe();
      setSensorHistoryActive(false);
      if (searchOpen) void setSensorsRequested(false).catch(reportError);
      dispose?.();
    });
  }
  return () => {
    consumers--;
    // React Strict Mode remounts effects before this microtask runs.
    queueMicrotask(() => {
      if (consumers || !connection) return;
      const closing = connection;
      void closing.then((dispose) => {
        if (consumers || connection !== closing) return;
        dispose();
        connection = undefined;
      });
    });
  };
}

const noGpus: GpuMetrics[] = [];
const noDisks: DiskMetrics[] = [];
const noAdapters: NetworkMetrics[] = [];
const noSensors: SensorReading[] = [];

export const useStaticSystemInfo = () => useTelemetryStore((state) => state.staticInfo);
export const useCpuTelemetry = () => useTelemetryStore(useShallow((state) => state.latest?.cpu ?? null));
export const useGpuList = () => useTelemetryStore(useShallow((state) => state.latest?.gpus ?? noGpus));
export const useGpuTelemetry = (id?: string) => useTelemetryStore(useShallow((state) => {
  const gpus = state.latest?.gpus;
  return (id === undefined ? gpus?.[0] : gpus?.find((gpu) => gpu.id === id)) ?? null;
}));
export const useMemoryTelemetry = () => useTelemetryStore(useShallow((state) => state.latest?.memory ?? null));
export const useDiskTelemetry = () => useTelemetryStore(useShallow((state) => state.latest?.disks ?? noDisks));
const WIFI_ADAPTER_RE = /wi-?fi|wlan|wireless/i;
const VIRTUAL_ADAPTER_RE = /vmware|vethernet|hyper-v|virtualbox|clash|tap|tun|wsl|loopback|tailscale|zerotier/i;

export function pickDefaultAdapter(adapters: readonly NetworkMetrics[]): NetworkMetrics | null {
  if (!adapters.length) return null;
  const up = adapters.filter((adapter) => adapter.isUp);
  return (
    up.find((adapter) => WIFI_ADAPTER_RE.test(adapter.interfaceName))
    ?? up.find((adapter) => !VIRTUAL_ADAPTER_RE.test(adapter.interfaceName))
    ?? up[0]
    ?? adapters[0]
  );
}

export const useNetworkList = () => useTelemetryStore(useShallow((state) => state.latest?.network ?? noAdapters));
export const useNetworkTelemetry = (interfaceName?: string) => useTelemetryStore(useShallow((state) => {
  const adapters = state.latest?.network;
  if (!adapters?.length) return null;
  return (interfaceName === undefined
    ? pickDefaultAdapter(adapters)
    : adapters.find((adapter) => adapter.interfaceName === interfaceName)) ?? null;
}));
export const useFpsTelemetry = () => useTelemetryStore(useShallow((state) => state.latest?.fps ?? null));
export const useSensorsList = () => useTelemetryStore((state) => state.latest?.sensors ?? noSensors);
