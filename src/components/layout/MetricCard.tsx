import type { ReactNode } from "react";

export type MetricTone = "sky" | "emerald" | "amber" | "rose";

interface MetricCardProps {
  title: string;
  subtitle?: ReactNode;
  status?: ReactNode;
  headerAction?: ReactNode;
  tone?: MetricTone;
  value?: ReactNode;
  unit?: string;
  secondary?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  className?: string;
  onClick?: () => void;
}

export function MetricCard({ title, subtitle, status, headerAction, tone = "sky", value, unit, secondary,
  children, footer, className = "", onClick }: MetricCardProps) {
  return (
    <section className={`card ${className}`} aria-label={title}>
      <div>
        <header className="card-head">
          <div className="min-w-0">
            <h2 className="card-title">
              {onClick ? <button type="button" className="card-link" onClick={onClick}>{title}</button> : title}
            </h2>
            {subtitle != null && <div className="card-hw truncate">{subtitle}</div>}
          </div>
          {headerAction ?? (status != null && <span className={`status-tag status-${tone}`}>{status}</span>)}
        </header>
        {(value != null || secondary != null) && (
          <div className="metric-row">
            {value != null && <div className="metric-primary num">{value}{unit && <span className="metric-unit">{unit}</span>}</div>}
            {secondary != null && <div className="metric-sub-group">{secondary}</div>}
          </div>
        )}
        {children}
      </div>
      {footer != null && <footer className="card-foot">{footer}</footer>}
    </section>
  );
}
