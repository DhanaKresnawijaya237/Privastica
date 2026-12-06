import type { MetricTone } from "../layout/MetricCard";

interface Segment {
  value: number;
  tone: MetricTone;
}

interface MetricBarProps {
  value: number | null;
  max?: number;
  label: string;
  tone?: MetricTone;
  segments?: readonly Segment[];
  warmAt?: number;
  criticalAt?: number;
  className?: string;
}

export function MetricBar({ value, max = 100, label, tone, segments, warmAt = 75, criticalAt = 90,
  className = "" }: MetricBarProps) {
  const valid = value != null && Number.isFinite(value) && Number.isFinite(max) && max > 0;
  const progress = valid ? Math.min(max, Math.max(0, value)) : 0;
  const pct = valid ? progress / max * 100 : 0;
  const active = tone ?? (pct >= criticalAt ? "rose" : pct >= warmAt ? "amber" : "sky");
  let remaining = 100;
  return (
    <div className={`bar-track metric-bar ${className}`} role="progressbar" aria-label={label}
      aria-valuemin={0} aria-valuemax={max > 0 && Number.isFinite(max) ? max : 100}
      aria-valuenow={valid ? progress : undefined} aria-valuetext={valid ? undefined : "Unavailable"}>
      {valid && segments ? segments.map(({ value: segment, tone: color }, index) => {
        const width = Number.isFinite(segment) ? Math.min(remaining, Math.max(0, segment / max * 100)) : 0;
        remaining -= width;
        return <span key={index} className={`bar-fill bar-${color}`} style={{ width: `${width}%` }} />;
      }) : <span className={`bar-fill bar-${active}`} style={{ width: `${pct}%` }} />}
    </div>
  );
}
