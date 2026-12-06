import { TelemetryPlot, type TelemetryPlotProps } from "./TelemetryPlot";

export type { ChartSeries } from "./TelemetryPlot";

export function UPlotSparkline({ height = 42, ...props }: TelemetryPlotProps) {
  return <TelemetryPlot {...props} height={height} compact />;
}
