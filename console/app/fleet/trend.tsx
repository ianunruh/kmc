import { useId, useState, type ReactNode } from "react";
import { useTimeZone } from "~/lib/time-zone";
import { Panel, fmt, type Scope } from "./ui";
import {
  windows,
  total,
  reportingScope,
  type Metric,
  type Series,
  type Cluster,
} from "./model";

const names: Record<Metric, string> = {
  cpu: "CPU usage",
  ram: "Memory working set",
  cpuReq: "CPU requests",
  ramReq: "Memory requests",
  rx: "Worker uplink traffic",
  tx: "Worker uplink traffic",
  raw: "Ceph raw growth",
  volume: "Fullest filesystems",
};
const units: Record<Metric, string> = {
  cpu: "cores",
  ram: "GiB",
  cpuReq: "cores",
  ramReq: "GiB",
  rx: "Mb/s",
  tx: "Mb/s",
  raw: "GiB",
  volume: "%",
};
const colors = ["mint", "blue", "violet", "cyan", "amber", "pink"];
export const seriesColor = (index: number) => colors[index % colors.length];
export function summed(clusters: Cluster[], key: Metric) {
  const a = clusters.map((c) => c.history[key]);
  const length = Math.max(...a.map((row) => row?.length ?? 0), 0);
  return Array.from({ length }, (_, i) => total(a.map((row) => row?.[i] ?? null)));
}
function domain(values: Series, zero = false) {
  let min = Infinity,
    max = -Infinity;
  for (const v of values)
    if (v != null) {
      min = Math.min(min, v);
      max = Math.max(max, v);
    }
  if (!Number.isFinite(min)) return null;
  const pad = max === min ? Math.max(Math.abs(max) * 0.005, 0.01) : (max - min) * 0.12;
  return {
    low: zero ? Math.min(0, min) : Math.max(min >= 0 ? 0 : -Infinity, min - pad),
    high: max + pad,
  };
}
function paths(values: Series, low: number, high: number) {
  let line = "",
    area = "",
    last: number | null = null;
  values.forEach((v, i) => {
    const x = (100 * i) / (values.length - 1);
    if (v == null) {
      if (last != null) area += `L${last} 100Z`;
      last = null;
      return;
    }
    const y = (100 * (high - v)) / (high - low);
    const point = x.toFixed(2) + " " + y.toFixed(2);
    line += (last == null ? "M" : "L") + point;
    area += (last == null ? `M${x} 100L` : "L") + point;
    last = x;
    if (i === values.length - 1) area += `L${x} 100Z`;
  });
  return { line, area };
}
function Curve({
  values,
  low,
  high,
  color,
  index,
}: {
  values: Series;
  low: number;
  high: number;
  color: string;
  index?: number;
}) {
  const id = useId();
  const { line, area } = paths(values, low, high);
  const ink = "var(--" + color + ")";
  return (
    <g>
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop stopColor={ink} stopOpacity=".22" />
          <stop offset="1" stopColor={ink} stopOpacity=".01" />
        </linearGradient>
      </defs>
      <path fill={`url(#${id})`} d={area} />
      <path
        fill="none"
        d={line}
        stroke={ink}
        strokeWidth={index == null ? 1.5 : 2}
        strokeDasharray={index && index % 2 ? "5 3" : undefined}
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </g>
  );
}
export function Spark({ values, color }: { values: Series; color: string }) {
  const scale = domain(values);
  return scale ? (
    <svg
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      className="fl-spark"
      aria-hidden="true"
    >
      <Curve values={values} color={color} {...scale} />
    </svg>
  ) : (
    <span className="fl-missing">No history</span>
  );
}
export function Trend({
  scope,
  metric,
  actions,
  footer,
}: {
  scope: Scope;
  metric: Metric;
  actions?: ReactNode;
  footer?: ReactNode;
}) {
  const { stats, range } = scope;
  const { step, seconds } = windows[range];
  const last = seconds / step;
  const cursor = useState<number | null>(null);
  const network = metric === "rx" || metric === "tx";
  const traffic = network ? reportingScope(stats, "rx") : stats;
  const lines = network
    ? [
        { name: "Receive", a: summed(traffic.online, "rx") },
        { name: "Transmit", a: summed(traffic.online, "tx") },
      ]
    : stats.online.map((c) => {
        const series = c.history[metric] ?? [];
        const base = series.find((x) => x != null);
        return {
          name: c.id,
          a:
            metric === "raw"
              ? series.map((v) => (v == null || base == null ? null : (v - base) * 1024))
              : series,
        };
      });
  const samples =
    network || metric === "volume"
      ? lines.flatMap((l) => l.a)
      : Array.from({ length: last + 1 }, (_, i) =>
          total(lines.map((l) => l.a[i] ?? null)),
        );
  const peak = Math.max(...samples.filter((v): v is number => v != null));
  const complete =
    traffic.online.length === scope.clusters.length &&
    (!network || stats.reporting === stats.workers.length) &&
    lines.every((l) => l.a.length > 0 && l.a.every((v) => v != null));
  return (
    <TrendPanel
      scope={scope}
      title={names[metric]}
      unit={units[metric]}
      lines={lines}
      cursor={cursor}
      zero={network || metric === "raw"}
      precision={network ? 0 : metric === "raw" ? 2 : 1}
      complete={complete}
      peak={peak}
      peakLabel={
        network
          ? "Peak rate"
          : metric === "volume"
            ? "Highest"
            : metric === "raw"
              ? "Peak change"
              : stats.online.length < scope.clusters.length
                ? "Observed peak"
                : "Fleet peak"
      }
      actions={actions}
      footer={footer}
    />
  );
}

export function TrendPanel({
  scope,
  title,
  unit,
  lines,
  cursor: [cursor, setCursor],
  zero,
  precision,
  complete,
  peak,
  peakLabel,
  actions,
  footer,
}: {
  scope: Scope;
  title: string;
  unit: string;
  lines: { name: string; a: Series }[];
  cursor: [number | null, (index: number | null) => void];
  zero: boolean;
  precision: number;
  complete: boolean;
  peak: number;
  peakLabel: string;
  actions?: ReactNode;
  footer?: ReactNode;
}) {
  const { range, end } = scope;
  const { formats } = useTimeZone();
  const { step } = windows[range];
  const last = Math.max(1, ...lines.map((l) => l.a.length - 1));
  const index = Math.min(last, cursor ?? last);
  const scale = domain(
    lines.flatMap((l) => l.a),
    zero,
  );
  if (scale && unit === "%" && zero) scale.high = Math.min(100, Math.max(1, scale.high));
  if (scale && unit === "ms") {
    // Keep all five tick labels distinct even when RTT varies by less than 1 ms.
    scale.low = Math.floor(scale.low);
    scale.high = scale.low + 4 * Math.ceil((scale.high - scale.low) / 4);
  }
  const time = (i: number) => (end + (i - last) * step) * 1000;
  const sample = new Date(time(index));
  const timestamp = (
    <time dateTime={sample.toISOString()}>{formats.sample.format(sample)}</time>
  );
  const tick = range === "7d" ? formats.date : formats.clock;
  const reading = lines
    .map((l) => l.name + " " + fmt(l.a[index] ?? null, precision) + " " + unit)
    .join(", ");
  return (
    <Panel
      title={
        <>
          {title} <small>{unit}</small>
        </>
      }
      actions={actions ?? <small>{timestamp}</small>}
      footer={
        <>
          <span>
            {complete ? "" : "Partial · "}
            {step / 60} min samples · {range}
          </span>
          {Number.isFinite(peak) && (
            <span>
              {peakLabel} {fmt(peak, precision)} {unit}
            </span>
          )}
          {footer}
        </>
      }
    >
      {scale ? (
        <div className="fl-chart">
          <div className="fl-key">
            {lines.map((line, i) => (
              <span key={line.name}>
                <i
                  style={{
                    background: `var(--${seriesColor(i)})`,
                    borderRadius: i % 2 ? "1px" : "50%",
                  }}
                />
                {line.name} <b>{fmt(line.a[index] ?? null, precision)}</b>
              </span>
            ))}
            {actions && timestamp}
          </div>
          <div className="fl-plot">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="fl-tick" style={{ top: i * 25 + "%" }}>
                <span>
                  {fmt(
                    scale.high - ((scale.high - scale.low) * i) / 4,
                    scale.high - scale.low < 1 ? 3 : precision,
                  )}
                </span>
              </div>
            ))}
            <svg
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              role="img"
              aria-label={title + " · " + range}
            >
              {lines.map((l, i) => (
                <Curve
                  key={l.name}
                  values={l.a}
                  {...scale}
                  color={seriesColor(i)}
                  index={i}
                />
              ))}
            </svg>
            <div className="fl-cursor" style={{ left: (index * 100) / last + "%" }}>
              {lines.map(
                (l, i) =>
                  l.a[index] != null && (
                    <b
                      key={l.name}
                      style={{
                        top:
                          (100 * (scale.high - l.a[index])) / (scale.high - scale.low) +
                          "%",
                        background: `var(--${seriesColor(i)})`,
                      }}
                    />
                  ),
              )}
            </div>
            <input
              aria-label={"Inspect " + title + " sample"}
              aria-valuetext={reading + " at " + formats.absolute.format(sample)}
              type="range"
              min={0}
              max={last}
              value={index}
              onChange={(e) => setCursor(Number(e.currentTarget.value))}
              onPointerMove={(e) => {
                const box = e.currentTarget.getBoundingClientRect();
                setCursor(
                  Math.max(0, Math.round(((e.clientX - box.left) / box.width) * last)),
                );
              }}
              onPointerLeave={() => setCursor(null)}
              onBlur={() => setCursor(null)}
            />
            <div className="fl-dates">
              {[0, 1, 2, 3, 4].map((i) => (
                <span key={i}>{tick.format(time((i * last) / 4))}</span>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div className="fl-empty">
          {scope.clusters.some((c) => c.pending)
            ? "Loading trends…"
            : "No trend samples for this scope."}
        </div>
      )}
    </Panel>
  );
}
