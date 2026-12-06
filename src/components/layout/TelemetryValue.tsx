export interface TelemetryValueProps {
  value?: number | null;
  unit?: string;
  digits?: number;
  formatter?: (value: number) => string;
  unavailable?: string;
  className?: string;
}

export function TelemetryValue({
  value,
  unit = "",
  digits = 1,
  formatter,
  unavailable = "No reading reported.",
  className = "",
}: TelemetryValueProps) {
  if (value == null || !Number.isFinite(value)) {
    return (
      <span
        className={`num text-[var(--text-caption)]${className ? ` ${className}` : ""}`}
        title={unavailable}
        aria-label={unavailable}
        role="img"
      >
        —
      </span>
    );
  }
  const text = formatter
    ? formatter(value)
    : `${value.toFixed(digits)}${unit === "%" ? unit : unit ? ` ${unit}` : ""}`;
  return <span className={`num${className ? ` ${className}` : ""}`}>{text}</span>;
}
