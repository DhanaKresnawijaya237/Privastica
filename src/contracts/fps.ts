export interface FpsMetrics {
  activeProcess: string | null;
  currentFps: number | null;
  onePercentLowFps: number | null;
  avgFrameTimeMs: number | null;
  gpuBusyMs: number | null;
}
