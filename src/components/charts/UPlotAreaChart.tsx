import { TelemetryPlot, type TelemetryPlotProps } from "./TelemetryPlot";

export type { ChartSeries } from "./TelemetryPlot";

export function UPlotAreaChart(props: TelemetryPlotProps) {
  return <TelemetryPlot {...props} compact={false} />;
}
