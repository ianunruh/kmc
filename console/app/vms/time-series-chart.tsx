import { useId, useMemo, useState } from "react";
import { Group, SegmentedControl, Text } from "@mantine/core";
import { useElementSize } from "@mantine/hooks";
import {
  METRICS_RANGES,
  type MetricsRange,
  type MetricSeries,
} from "~/lib/prometheus/types";

const COLORS = [
  "var(--mantine-color-teal-text)",
  "var(--mantine-color-blue-text)",
  "var(--mantine-color-yellow-text)",
  "var(--mantine-color-grape-text)",
  "var(--mantine-color-red-text)",
  "var(--mantine-color-dimmed)",
];

export type TimeSeriesChartProps = {
  series: MetricSeries[];
  height?: number;
  /** Format a raw y value for axis / tooltip. */
  formatValue: (v: number) => string;
  range: MetricsRange;
  emptyLabel?: string;
};

type HoverState = {
  t: number;
  values: Array<{ label: string; color: string; v: number }>;
};

export function MetricsRangeControl({
  value,
  onChange,
}: {
  value: MetricsRange;
  onChange: (value: MetricsRange) => void;
}) {
  return (
    <SegmentedControl<MetricsRange>
      aria-label="Time range"
      data={METRICS_RANGES}
      value={value}
      onChange={onChange}
      size="sm"
      styles={{
        root: { border: "1px solid var(--kmc-control-border)" },
        label: { minWidth: 52, padding: "6px 12px", fontWeight: 600 },
      }}
    />
  );
}

const clock = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

export function chartTimeTicks(
  start: number,
  end: number,
  width: number,
  range: MetricsRange,
) {
  // Timestamps show whole minutes. Leave room for the second line on day views.
  const spacing = range === "24h" ? 80 : 64;
  const intervals = Math.min(
    4,
    Math.floor(width / spacing),
    Math.floor((end - start) / 60),
  );
  if (intervals < 1) return [end];
  return Array.from(
    { length: intervals + 1 },
    (_, i) => start + ((end - start) * i) / intervals,
  );
}

function niceMax(max: number): number {
  if (!Number.isFinite(max) || max <= 0) return 1;
  const exp = Math.floor(Math.log10(max));
  const base = 10 ** exp;
  const n = max / base;
  const nice = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return nice * base;
}

/**
 * Lightweight multi-series SVG line chart for the console UI (no chart lib).
 */
export function TimeSeriesChart({
  series,
  height = 188,
  formatValue,
  range,
  emptyLabel = "No data",
}: TimeSeriesChartProps) {
  const gradId = useId().replace(/:/g, "");
  const [hover, setHover] = useState<HoverState | null>(null);

  const { ref, width } = useElementSize();
  const showDate = range === "24h";

  const layout = useMemo(() => {
    const active = series.filter((s) => s.points.length > 0);
    const allPoints = active.flatMap((s) => s.points);
    if (allPoints.length === 0) return null;

    const tMin = Math.min(...allPoints.map((p) => p.t));
    const tMax = Math.max(...allPoints.map((p) => p.t));
    const vMaxRaw = Math.max(...allPoints.map((p) => p.v), 0);
    const vMax = niceMax(vMaxRaw * 1.08);
    const tSpan = Math.max(tMax - tMin, 1);

    const yTicks = Array.from({ length: 4 }, (_, i) => {
      const v = (vMax * i) / 3;
      return { v, label: formatValue(v) };
    });
    // Lay out in CSS pixels. Reserve space for units and center the end timestamps.
    const longest = Math.max(...yTicks.map((tick) => tick.label.length));
    const edge = showDate ? 38 : 26;
    const pad = {
      top: 14,
      right: edge,
      bottom: showDate ? 50 : 32,
      left: Math.max(edge, longest * 9 + 14),
    };
    const innerW = Math.max(1, width - pad.left - pad.right);
    const innerH = height - pad.top - pad.bottom;
    const xOf = (t: number) => pad.left + ((t - tMin) / tSpan) * innerW;
    const yOf = (v: number) => pad.top + innerH - (Math.max(v, 0) / vMax) * innerH;

    const paths = active.map((s, i) => {
      const color = COLORS[i % COLORS.length]!;
      const pts = s.points;
      if (pts.length === 0) return { ...s, color, line: "", area: "" };
      const line = pts
        .map(
          (p, idx) =>
            `${idx === 0 ? "M" : "L"}${xOf(p.t).toFixed(1)},${yOf(p.v).toFixed(1)}`,
        )
        .join(" ");
      const area =
        line +
        ` L${xOf(pts[pts.length - 1]!.t).toFixed(1)},${(pad.top + innerH).toFixed(1)}` +
        ` L${xOf(pts[0]!.t).toFixed(1)},${(pad.top + innerH).toFixed(1)} Z`;
      return { ...s, color, line, area };
    });

    const densest = active.reduce((a, b) => (a.points.length >= b.points.length ? a : b));
    const times = densest.points.map((p) => p.t);
    const xTicks = chartTimeTicks(tMin, tMax, innerW, range);

    return { pad, innerW, innerH, xOf, yOf, paths, xTicks, yTicks, times };
  }, [series, height, width, formatValue, showDate, range]);

  if (!layout) {
    return (
      <div
        style={{
          height,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          border: "1px dashed var(--kmc-border)",
          borderRadius: "var(--mantine-radius-md)",
          background: "var(--kmc-bg)",
        }}
      >
        <Text size="sm" c="gray">
          {emptyLabel}
        </Text>
      </div>
    );
  }

  const { pad, innerW, innerH, paths, xTicks, yTicks, times, xOf, yOf } = layout;

  function onMove(clientX: number, rect: DOMRect) {
    const svgX = clientX - rect.left;
    const plotX = svgX - pad.left;
    if (plotX < 0 || plotX > innerW) {
      setHover(null);
      return;
    }
    // nearest time index
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < times.length; i++) {
      const dist = Math.abs(xOf(times[i]!) - svgX);
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    }
    const t = times[best]!;
    const values = paths.map((p) => {
      // nearest point in this series
      let nearest = p.points[0]!;
      let d = Infinity;
      for (const pt of p.points) {
        const dd = Math.abs(pt.t - t);
        if (dd < d) {
          d = dd;
          nearest = pt;
        }
      }
      return { label: p.label, color: p.color, v: nearest.v };
    });
    setHover({ t, values });
  }

  return (
    <div ref={ref} style={{ position: "relative", width: "100%" }}>
      <Group gap="md" mb={6} wrap="wrap">
        {paths.map((p) => (
          <Group key={p.id} gap={6}>
            <span
              style={{
                width: 10,
                height: 10,
                borderRadius: 2,
                background: p.color,
                display: "inline-block",
              }}
            />
            <Text size="sm" c="gray">
              {p.label}
            </Text>
          </Group>
        ))}
      </Group>

      <svg
        width="100%"
        height={height}
        style={{
          display: "block",
          fontSize: 14,
          fontWeight: 500,
          fontVariantNumeric: "tabular-nums",
          fill: "var(--kmc-secondary)",
          background: "var(--kmc-bg)",
          borderRadius: "var(--mantine-radius-md)",
        }}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => onMove(e.clientX, e.currentTarget.getBoundingClientRect())}
        role="img"
        aria-label={`${paths.map((p) => p.label).join(", ")} · ${range}`}
      >
        <defs>
          {paths.map((p, i) => (
            <linearGradient key={p.id} id={`${gradId}-${i}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={p.color} stopOpacity={0.22} />
              <stop offset="100%" stopColor={p.color} stopOpacity={0} />
            </linearGradient>
          ))}
        </defs>

        {/* grid */}
        {yTicks.map(({ v, label }, i) => {
          const y = yOf(v);
          return (
            <g key={`y-${i}`}>
              <line
                x1={pad.left}
                x2={pad.left + innerW}
                y1={y}
                y2={y}
                stroke="var(--kmc-border)"
                strokeWidth={1}
              />
              <text x={pad.left - 8} y={y + 5} textAnchor="end">
                {label}
              </text>
            </g>
          );
        })}
        {xTicks.map((t) => (
          <text key={t} x={xOf(t)} y={pad.top + innerH + 22} textAnchor="middle">
            {clock.format(t * 1000)}
            {showDate && (
              <tspan x={xOf(t)} dy={18}>
                {date.format(t * 1000)}
              </tspan>
            )}
          </text>
        ))}

        {/* areas + lines (domain last if present so it sits on top as guide) */}
        {paths.map((p, i) => (
          <g key={p.id}>
            {p.id !== "domain" && p.area && (
              <path d={p.area} fill={`url(#${gradId}-${i})`} stroke="none" />
            )}
            <path
              d={p.line}
              fill="none"
              stroke={p.color}
              strokeWidth={p.id === "domain" ? 1.25 : 1.75}
              strokeDasharray={p.id === "domain" ? "4 3" : undefined}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          </g>
        ))}

        {/* hover crosshair */}
        {hover && (
          <g>
            <line
              x1={xOf(hover.t)}
              x2={xOf(hover.t)}
              y1={pad.top}
              y2={pad.top + innerH}
              stroke="var(--kmc-secondary)"
              strokeWidth={1}
              strokeDasharray="3 3"
            />
            {hover.values.map((val, i) => {
              const p = paths[i];
              if (!p) return null;
              return (
                <circle
                  key={val.label}
                  cx={xOf(hover.t)}
                  cy={yOf(val.v)}
                  r={4}
                  fill={val.color}
                  stroke="var(--kmc-bg)"
                  strokeWidth={1}
                />
              );
            })}
          </g>
        )}

        {/* invisible hit area */}
        <rect
          x={pad.left}
          y={pad.top}
          width={innerW}
          height={innerH}
          fill="transparent"
        />
      </svg>

      {hover && (
        <div
          style={{
            position: "absolute",
            top: 28,
            right: xOf(hover.t) < width / 2 ? 8 : undefined,
            left: xOf(hover.t) >= width / 2 ? 8 : undefined,
            background: "var(--kmc-panel)",
            border: "1px solid var(--kmc-border)",
            borderRadius: "var(--mantine-radius-md)",
            padding: "8px 10px",
            pointerEvents: "none",
            minWidth: 120,
            boxShadow: "0 4px 16px rgba(0,0,0,0.4)",
          }}
        >
          <Text size="sm" c="gray" mb={4}>
            {showDate && `${date.format(hover.t * 1000)} · `}
            {clock.format(hover.t * 1000)}
          </Text>
          {hover.values.map((v) => (
            <Group key={v.label} gap={6} justify="space-between" wrap="nowrap">
              <Group gap={6} wrap="nowrap">
                <span
                  style={{
                    width: 9,
                    height: 9,
                    borderRadius: 1,
                    background: v.color,
                    display: "inline-block",
                  }}
                />
                <Text size="sm">{v.label}</Text>
              </Group>
              <Text size="sm" ff="monospace">
                {formatValue(v.v)}
              </Text>
            </Group>
          ))}
        </div>
      )}
    </div>
  );
}
