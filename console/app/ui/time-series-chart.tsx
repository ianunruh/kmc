import { memo, useId, useState, type ReactNode } from "react";
import { SegmentedControl, Tooltip } from "@mantine/core";
import { useElementSize } from "@mantine/hooks";
import { useTimeZone } from "~/lib/time-zone";
import { Panel } from "./panel";

type Series = (number | null)[];
export type ChartLine = { name: string; a: Series; guide?: boolean };
export type ChartCursor = { chart: string; index: number };
export type ChartControl = [ChartCursor | null, (cursor: ChartCursor | null) => void];

export function useChartCursor(): ChartControl {
  return useState<ChartCursor | null>(null);
}

export function Segment<T extends string>({
  options,
  label,
  selected,
  onChange,
}: {
  options: readonly T[];
  label: string;
  selected: T;
  onChange: (value: T) => void;
}) {
  return (
    <SegmentedControl<T>
      className="kmc-metric-selector"
      aria-label={label}
      data={options}
      value={selected}
      onChange={onChange}
      size="sm"
    />
  );
}

const colors = ["mint", "blue", "violet", "cyan", "amber", "pink"];
export const seriesColor = (index: number) => colors[index % colors.length];

export function sampleTime(end: number, step: number, last: number, index: number) {
  return new Date((end + (index - last) * step) * 1000);
}

export function SampleTime({ sample, seconds }: { sample: Date; seconds?: boolean }) {
  const { formats } = useTimeZone();
  return (
    <time dateTime={sample.toISOString()}>
      {(seconds ? formats.absolute : formats.sample).format(sample)}
    </time>
  );
}

export function chartTimeTicks(start: number, end: number, width: number, range: string) {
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
    const x = (100 * i) / Math.max(1, values.length - 1);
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
const Curve = memo(function Curve({
  values,
  low,
  high,
  color,
  index,
  guide,
}: {
  values: Series;
  low: number;
  high: number;
  color: string;
  index?: number;
  guide?: boolean;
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
      {!guide && <path fill={`url(#${id})`} d={area} />}
      <path
        fill="none"
        d={line}
        stroke={ink}
        strokeWidth={index == null || guide ? 1.5 : 2}
        strokeDasharray={guide || (index != null && index % 2) ? "5 3" : undefined}
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </g>
  );
});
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

// Keep pixel-by-pixel pointer movement local. Only sample changes update linked charts.
function Inspector({
  title,
  description,
  last,
  cursor: [cursor, setCursor],
  children,
}: {
  title: string;
  description: string;
  last: number;
  cursor: ChartControl;
  children: ReactNode;
}) {
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  const active = cursor?.chart === title;
  function select(index: number) {
    if (!active || cursor.index !== index) setCursor({ chart: title, index });
  }
  function clearCursor() {
    if (active) setCursor(null);
    setPointer(null);
  }
  return (
    <>
      <input
        aria-label={"Inspect " + title + " sample"}
        aria-valuetext={description}
        type="range"
        min={0}
        max={last}
        value={Math.min(last, cursor?.index ?? last)}
        onChange={(e) => {
          const i = Number(e.currentTarget.value);
          select(i);
          setPointer({ x: i / last, y: 0.5 });
        }}
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          const x = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
          select(Math.round(x * last));
          setPointer({ x, y: (e.clientY - box.top) / box.height });
        }}
        onPointerLeave={clearCursor}
        onBlur={clearCursor}
        onKeyDown={(e) => {
          if (e.key === "Escape") clearCursor();
        }}
      />
      {pointer && active && (
        <Tooltip
          opened
          offset={14}
          transitionProps={{ duration: 0 }}
          classNames={{ tooltip: "fl-chart-tip" }}
          label={children}
        >
          <span
            className="fl-tip-anchor"
            style={{ left: pointer.x * 100 + "%", top: pointer.y * 100 + "%" }}
            aria-hidden
          />
        </Tooltip>
      )}
    </>
  );
}

export function TimeSeriesChart({
  title,
  range,
  end,
  step,
  lines,
  cursor,
  unit,
  formatValue,
  formatTick,
  zero = false,
  complete,
  actions,
  footer,
  emptyLabel,
}: {
  title: string;
  range: string;
  end: number;
  step: number;
  lines: ChartLine[];
  cursor: ChartControl;
  unit?: string;
  formatValue: (value: number) => string;
  formatTick?: (value: number, span: number) => string;
  zero?: boolean;
  complete: boolean;
  actions?: ReactNode;
  footer?: ReactNode;
  emptyLabel: string;
}) {
  const { formats } = useTimeZone();
  const { ref, width } = useElementSize();
  const last = Math.max(1, ...lines.map((l) => l.a.length - 1));
  const index = Math.min(last, cursor[0]?.index ?? last);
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

  const sample = sampleTime(end, step, last, index);
  const dates = chartTimeTicks(end - step * last, end, width || 480, range);
  const ticks = scale
    ? [0, 1, 2, 3, 4].map((i) => {
        const span = scale.high - scale.low;
        const value = scale.high - (span * i) / 4;
        return formatTick ? formatTick(value, span) : formatValue(value);
      })
    : [];
  const suffix = unit === "%" ? "%" : unit ? " " + unit : "";
  const readings = lines.map(({ name, a }, i) => {
    const v = a[index];
    const value = v == null ? "—" : formatValue(v);
    const marker = (
      <i
        style={{
          background: `var(--${seriesColor(i)})`,
          borderRadius: i % 2 ? "1px" : "50%",
        }}
      />
    );

    return { name, marker, value, label: v == null ? value : value + suffix };
  });
  const reading = readings.map((r) => r.name + " " + r.label).join(", ");
  return (
    <Panel
      title={
        <>
          {title} {unit && <small>{unit}</small>}
        </>
      }
      actions={actions}
      footer={
        <>
          <span>
            {complete ? "" : "Partial · "}
            {step < 60 ? step + " sec" : step / 60 + " min"} samples · {range}
          </span>
          {footer}
        </>
      }
    >
      {scale ? (
        <div className="fl-chart">
          <div className="fl-graph">
            <div className="fl-scale">
              {ticks.map((tick, i) => (
                <span key={i}>{tick}</span>
              ))}
            </div>
            <div className="fl-plot" ref={ref}>
              {ticks.map((_, i) => (
                <div key={i} className="fl-tick" style={{ top: i * 25 + "%" }} />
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
                    guide={l.guide}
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

              <Inspector
                title={title}
                description={reading + " at " + formats.absolute.format(sample)}
                last={last}
                cursor={cursor}
              >
                <SampleTime sample={sample} seconds={step < 60} />
                {readings.map(({ name, marker, label }) => (
                  <div key={name}>
                    {marker}
                    <span>{name}</span>
                    <b>{label}</b>
                  </div>
                ))}
              </Inspector>
            </div>
            <div className="fl-dates">
              {dates.map((t) => (
                <span key={t}>
                  {range === "7d"
                    ? formats.date.format(t * 1000)
                    : formats.clock.format(t * 1000)}
                  {range === "24h" && <small>{formats.date.format(t * 1000)}</small>}
                </span>
              ))}
            </div>
          </div>
          <div className="fl-key">
            {readings.map(({ name, marker, value }) => (
              <span key={name}>
                {marker}
                {name} <b>{value}</b>
              </span>
            ))}
          </div>
        </div>
      ) : (
        <div className="fl-empty">{emptyLabel}</div>
      )}
    </Panel>
  );
}
