import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import "./overlay.css";

interface OverlayFrame {
  cpuPct: number;
  cpuTemp: number | null;
  gpuPct: number | null;
  gpuTemp: number | null;
  ramPct: number;
  rxMbps: number;
  txMbps: number;
  fps: number | null;
}

const element = (id: string) => document.getElementById(id)!;
const cpu = element("cpu");
const gpu = element("gpu");
const ram = element("ram");
const network = element("network");
const fps = element("fps");
const fpsPill = element("fps-pill");
const metrics = element("metrics");
const lock = element("lock");
const errorOutput = element("overlay-error");

const formatProcessor = (usage: number | null, temp: number | null) => {
  const load = usage === null ? "—" : `${usage.toFixed(0)}%`;
  return temp === null ? load : `${load} · ${temp.toFixed(0)}°C`;
};

function draw(frame: OverlayFrame) {
  cpu.textContent = formatProcessor(frame.cpuPct, frame.cpuTemp);
  gpu.textContent = formatProcessor(frame.gpuPct, frame.gpuTemp);
  ram.textContent = `${frame.ramPct.toFixed(0)}%`;
  network.textContent = `↓${frame.rxMbps.toFixed(1)} ↑${frame.txMbps.toFixed(1)}`;
  fpsPill.hidden = frame.fps === null;
  fps.textContent = frame.fps?.toFixed(0) ?? "";
}

function setOpacity(opacity: number) {
  document.documentElement.style.setProperty("--overlay-opacity", String(opacity));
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
