import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { DASH, formatBinaryMb, formatBitrate, formatPercent, formatTemp } from "./utils/format";
import "./overlay.css";

interface OverlayFrame {
  cpuPct: number;
  cpuTemp: number | null;
  gpuPct: number | null;
  gpuTemp: number | null;
  gpuName?: string | null;
  ramPct: number;
  ramUsedMb?: number;
  ramTotalMb?: number;
  rxMbps: number;
  txMbps: number;
  rxBytesPerSec?: number;
  txBytesPerSec?: number;
  fps: number | null;
}

const element = (id: string) => document.getElementById(id)!;
const cpu = element("cpu");
const gpu = element("gpu");
const ram = element("ram");
const temp = element("temp");
const network = element("network");
const fps = element("fps");
const fpsRow = element("fps-row");
const metrics = element("metrics");
const dragTitle = element("drag-title");
const lock = element("lock");
const errorOutput = element("overlay-error");

function formatRam(frame: OverlayFrame): string {
  if (frame.ramUsedMb != null && frame.ramTotalMb != null && frame.ramTotalMb > 0) {
    return `${(frame.ramUsedMb / 1024).toFixed(1)} / ${formatBinaryMb(frame.ramTotalMb, 0)}`;
  }
  return formatPercent(frame.ramPct, 0);
}

function formatNet(frame: OverlayFrame): string {
  if (frame.rxBytesPerSec != null || frame.txBytesPerSec != null) {
    const totalBytes = (frame.rxBytesPerSec ?? 0) + (frame.txBytesPerSec ?? 0);
    return formatBitrate(totalBytes, 1);
  }
  const totalMbps = (frame.rxMbps ?? 0) + (frame.txMbps ?? 0);
  const bytesPerSec = (totalMbps * 1e6) / 8;
  return formatBitrate(bytesPerSec, 1);
}

function draw(frame: OverlayFrame) {
  cpu.textContent = formatPercent(frame.cpuPct, 1);
  gpu.textContent = frame.gpuPct === null ? DASH : formatPercent(frame.gpuPct, 1);
  ram.textContent = formatRam(frame);
  const primaryTemp = frame.cpuTemp ?? frame.gpuTemp;
  temp.textContent = formatTemp(primaryTemp, 1);
  network.textContent = formatNet(frame);
  fpsRow.hidden = frame.fps === null;
  fps.textContent = frame.fps !== null ? frame.fps.toFixed(0) : "";
}

function setOpacity(opacity: number) {
  const clamped = Number.isFinite(opacity) ? Math.max(0, Math.min(1, opacity)) : 0.9;
  document.documentElement.style.setProperty("--overlay-opacity", String(clamped));
}

function report(error: unknown) {
  errorOutput.textContent = String(error);
  errorOutput.hidden = false;
}

lock.addEventListener("click", () => {
  const locked = lock.getAttribute("aria-pressed") !== "true";
  const label = locked ? "Unlock overlay position" : "Lock overlay position";
  lock.setAttribute("aria-pressed", String(locked));
  lock.setAttribute("aria-label", label);
  lock.title = label;
  metrics.toggleAttribute("data-tauri-drag-region", !locked);
  dragTitle.toggleAttribute("data-tauri-drag-region", !locked);
});

element("close").addEventListener("click", () => {
  void invoke("update_settings", { patch: { overlayEnabled: false } }).catch(report);
});

async function connect() {
  const overlay = getCurrentWebviewWindow();
  await overlay.listen<OverlayFrame>("overlay-telemetry", ({ payload }) => draw(payload));
  await overlay.listen<number>("overlay-opacity", ({ payload }) => setOpacity(payload));
  const settings = await invoke<{ overlayOpacity: number }>("get_settings");
  setOpacity(settings.overlayOpacity);
}

void connect().catch(report);
