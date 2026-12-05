import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { TelemetryFrame } from "./contracts/telemetry";
import { startTelemetryStream, useMock } from "./services/ipc";
import "./styles/tokens.css";

function App() {
  const [frame, setFrame] = useState<TelemetryFrame>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!useMock) return;
    let active = true;
    let stop: (() => void) | undefined;
    void startTelemetryStream(1000, (sample) => {
      if (active) setFrame(sample);
    }).then((dispose) => {
      if (active) stop = dispose;
      else dispose();
    }).catch((reason: unknown) => {
      if (active) setError(String(reason));
    });
    return () => {
      active = false;
      stop?.();
    };
  }, []);

  return (
    <main className="min-h-screen bg-canvas p-8 text-slate-100">
      <h1 className="text-2xl font-semibold">Privastica</h1>
      <p className="mt-2 text-muted">{useMock ? "Mock telemetry" : "Live telemetry is pending."}</p>
      {error && <p role="alert" className="mt-4 text-red-300">{error}</p>}
      {useMock && !frame && !error && <p className="mt-4">Waiting for the first sample…</p>}
      {frame && (
        <dl className="mt-6 grid w-fit grid-cols-2 gap-x-8 gap-y-2 rounded-lg border border-white/10 bg-panel p-5">
          <dt>CPU usage</dt>
          <dd>{frame.cpu.totalUsagePct.toFixed(1)}%</dd>
          <dt>Sensors</dt>
          <dd>{frame.sensors.length}</dd>
        </dl>
      )}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
