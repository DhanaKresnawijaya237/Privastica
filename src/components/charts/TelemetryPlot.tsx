import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { HISTORY_CAPACITY, telemetryHistory, useTelemetryStore, type HistoryMetric } from "../../stores/telemetryStore";

export interface ChartSeries {
  metric: HistoryMetric;
  label: string;
  color?: string;
  multiplier?: number;
  fill?: boolean;
}

export interface TelemetryPlotProps {
  series: readonly ChartSeries[];
  label: string;
  height?: number;
  unit?: string;
  range?: readonly [min: number, max: number];
  grid?: boolean;
  className?: string;
}

const valueFormatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const timeFormatter = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" });

function formatAxisTime(epochSeconds: number): string {
  if (!Number.isFinite(epochSeconds)) return "";
  const date = new Date(epochSeconds * 1000);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function withUnit(value: number, unit: string) {
  return `${valueFormatter.format(value)}${unit && unit !== "%" ? " " : ""}${unit}`;
}

function cssColor(style: CSSStyleDeclaration, color: string): string {
  const trimmed = color.trim();
  const variable = /^var\((--[\w-]+)\)$/.exec(trimmed)?.[1];
  return variable ? style.getPropertyValue(variable).trim() || trimmed : trimmed;
}

function toRgba(color: string, alpha: number): string {
  const c = color.trim();
  const hex6 = /^#([0-9a-fA-F]{6})$/.exec(c);
  if (hex6) {
    const num = parseInt(hex6[1], 16);
    return `rgba(${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255}, ${alpha})`;
  }
  const hex3 = /^#([0-9a-fA-F]{3})$/.exec(c);
  if (hex3) {
    const h = hex3[1];
    const r = parseInt(h[0] + h[0], 16);
    const g = parseInt(h[1] + h[1], 16);
    const b = parseInt(h[2] + h[2], 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  const rgb = /^rgba?\(\s*(\d+)\s*[,\s]\s*(\d+)\s*[,\s]\s*(\d+)/.exec(c);
  if (rgb) {
    return `rgba(${rgb[1]}, ${rgb[2]}, ${rgb[3]}, ${alpha})`;
  }
  return `rgba(108, 184, 216, ${alpha})`;
}

function seriesConfigKey(
  series: readonly ChartSeries[],
  unit: string,
  range?: readonly [number, number],
): string {
  let key = `${unit}|${range ? `${range[0]},${range[1]}` : ""}`;
  for (let i = 0; i < series.length; i++) {
    const s = series[i];
    const metricId = typeof s.metric === "string" ? s.metric : s.metric.join(":");
    key += `|${metricId},${s.label},${s.color ?? ""},${s.multiplier ?? 1},${s.fill ?? ""}`;
  }
  return key;
}

export function TelemetryPlot({ series, label, height = 180, unit = "", range, grid = false,
  className = "", compact }: TelemetryPlotProps & { compact: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const config = useRef({ series, unit, range });
  const prevConfigKey = useRef("");
  const refresh = useRef<() => void>(undefined);
  const seriesCount = series.length;

  const currentKey = useMemo(
    () => seriesConfigKey(series, unit, range),
    [series, unit, range],
  );

  useLayoutEffect(() => {
    config.current = { series, unit, range };
    if (prevConfigKey.current !== currentKey) {
      prevConfigKey.current = currentKey;
      refresh.current?.();
    }
  }, [series, unit, range, currentKey]);

  useEffect(() => {
    const element = host.current;
    if (!element || !seriesCount) return;
    const style = getComputedStyle(element);
    const accent = ["var(--sky)", "var(--emerald)", "var(--amber)", "var(--rose)"];
    const colorAt = (index: number) => cssColor(style, config.current.series[index]?.color ?? accent[index % accent.length]);
    const times = new Float64Array(HISTORY_CAPACITY);
    const columns = Array.from({ length: seriesCount }, () => new Array<number | null>(HISTORY_CAPACITY));
    const data: uPlot.AlignedData = [times.subarray(0, 0), ...columns];
    const read = () => {
      const length = telemetryHistory.copyTimestamps(times, 1000);
      if (data[0].length !== length) data[0] = times.subarray(0, length);
      for (let index = 0; index < seriesCount; index++) {
        const line = config.current.series[index];
        if (line) telemetryHistory.copyValues(line.metric, columns[index], line.multiplier);
      }
    };

    const tooltip = document.createElement("div");
    tooltip.className = "plot-tooltip num";
    tooltip.hidden = true;
    tooltip.setAttribute("aria-hidden", "true");
    const font = `11px ${style.getPropertyValue("--font-mono")}`;
    const axisColor = cssColor(style, "var(--text-muted)");
    const gridColor = cssColor(style, "var(--border-hairline)");
    const skyFill = cssColor(style, "var(--sky-fill)");
    const axes: uPlot.Axis[] = [
      {
        font,
        stroke: axisColor,
        size: 30,
        gap: 6,
        space: 64,
        grid: { show: false },
        ticks: { show: false },
        values: (_plot, splits) => splits.map((value) => formatAxisTime(value)),
      },
      {
        font,
        stroke: axisColor,
        size: 72,
        space: 32,
        grid: { stroke: gridColor },
        ticks: { show: false },
        values: (_plot, splits) => splits.map((value) => withUnit(value, config.current.unit)),
      },
    ];
    const options: uPlot.Options = {
      width: Math.max(1, element.clientWidth),
      height,
      padding: compact ? [2, 0, 2, 0] : [8, 14, 4, 0],
      legend: { show: false },
      cursor: { show: !compact, drag: { x: false, y: false, setScale: false } },
      scales: {
        x: { time: true },
        y: { range: (_plot, min, max) => {
          const fixed = config.current.range;
          return fixed ? [fixed[0], fixed[1]] : uPlot.rangeNum(min, max, 0.08, true);
        } },
      },
      axes: compact ? [{ show: false }, { show: false }] : axes,
      series: [{}, ...columns.map((_, index): uPlot.Series => ({
        width: 1.5,
        stroke: () => colorAt(index),
        fill: (plot) => {
          const line = config.current.series[index];
          if (!(line?.fill ?? index === 0)) return "transparent";
          const color = colorAt(index);
          const stop = line?.color || index !== 0 ? toRgba(color, 0.26) : skyFill;
          const gradient = plot.ctx.createLinearGradient(0, plot.bbox.top, 0, plot.bbox.top + Math.max(1, plot.bbox.height));
          gradient.addColorStop(0, stop);
          gradient.addColorStop(1, "rgba(0, 0, 0, 0)");
          return gradient;
        },
        points: { show: false },
      }))],
      hooks: compact ? undefined : {
        setCursor: [(plot) => {
          const index = plot.cursor.idx;
          const timestamp = index == null ? undefined : plot.data[0][index];
          if (index == null || timestamp == null || (plot.cursor.left ?? -1) < 0) {
            tooltip.hidden = true;
            return;
          }
          const readings = config.current.series.map((line, offset) => {
            const value = columns[offset]?.[index];
            return `${line.label}: ${value == null ? "—" : withUnit(value, config.current.unit)}`;
          });
          tooltip.textContent = [timeFormatter.format(timestamp * 1000), ...readings].join("\n");
          tooltip.hidden = false;

          const cursorLeft = plot.cursor.left ?? 0;
          const cursorTop = plot.cursor.top ?? 8;
          const preferRight = cursorLeft + 12;
          const left = preferRight + tooltip.offsetWidth + 4 <= plot.over.clientWidth
            ? preferRight
            : Math.max(4, cursorLeft - tooltip.offsetWidth - 12);
          const maxTop = Math.max(4, plot.over.clientHeight - tooltip.offsetHeight - 4);
          const top = Math.min(Math.max(4, cursorTop + 10), maxTop);
          tooltip.style.left = `${left}px`;
          tooltip.style.top = `${top}px`;
        }],
      },
    };
    read();
    const plot = new uPlot(options, data, element);
    if (!compact) plot.over.append(tooltip);

    function update() {
      read();
      plot.setData(data);
    }
    refresh.current = update;
    const unsubscribe = useTelemetryStore.subscribe((state, before) => {
      if (state.latest !== before.latest) update();
    });

    let resizeRaf: number | null = null;
    const observer = new ResizeObserver(() => {
      if (resizeRaf !== null) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = null;
        const width = element.clientWidth;
        if (width > 0 && width !== plot.width) plot.setSize({ width, height });
      });
    });
    observer.observe(element);
    return () => {
      refresh.current = undefined;
      if (resizeRaf !== null) cancelAnimationFrame(resizeRaf);
      unsubscribe();
      observer.disconnect();
      plot.destroy();
    };
  }, [compact, height, seriesCount]);

  return <div ref={host} className={`telemetry-plot${grid && compact ? " plot-grid" : ""} ${className}`}
    role="img" aria-label={label} style={{ height }} />;
}
