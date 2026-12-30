import { SegmentedControl } from "@mantine/core";
import { useMemo } from "react";
import {
  METRICS_RANGES,
  type MetricSeries,
  type MetricsRange,
} from "~/lib/prometheus/types";
import { TimeSeriesChart, type ChartControl } from "./time-series-chart";
import { Panel } from "./panel";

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

type MetricsWindow = { start: number; end: number; stepSec: number; range: MetricsRange };

// Prometheus omits missing samples. Preserve the common time axis across series.
export function metricLines(
  series: MetricSeries[],
  { start, end, stepSec }: MetricsWindow,
) {
  const length = Math.floor((end - start) / stepSec) + 1;
  return series.map(({ id, label, points }) => {
    const a: (number | null)[] = Array(length).fill(null);
    for (const { t, v } of points) {
      const index = (t - start) / stepSec;
      if (Number.isInteger(index) && index >= 0 && index < length && Number.isFinite(v))
        a[index] = v;
    }
    return { id, name: label, a, guide: id === "domain" };
  });
}

// A combined rate is only known when every contributing series reported at that time.
export function metricPeak(
  lines: ReturnType<typeof metricLines>,
  peak: MetricSeries | "total",
) {
  const selected = peak === "total" ? lines : lines.filter((line) => line.id === peak.id);
  if (!selected.length) return;
  let value = -Infinity;
  for (let i = 0; i < selected[0].a.length; i++) {
    let total: number | null = 0;
    for (const line of selected) {
      const v = line.a[i];
      if (v == null) {
        total = null;
        break;
      }
      total += v;
    }
    if (total != null) value = Math.max(value, total);
  }
  if (!Number.isFinite(value)) return;
  const label =
    selected.length > 1
      ? "Peak total"
      : lines.length > 1
        ? "Peak " + selected[0].name.toLowerCase()
        : "Peak";
  return { label, value };
}

export function MetricsChart({
  title,
  series,
  data,
  cursor,
  formatValue,
  emptyLabel = "No data",
  peak,
}: {
  title: string;
  series?: MetricSeries[];
  data?: MetricsWindow;
  cursor: ChartControl;
  formatValue: (value: number) => string;
  emptyLabel?: string;
  peak?: MetricSeries | "total";
}) {
  const lines = useMemo(
    () => (data && series ? metricLines(series, data) : []),
    [data, series],
  );
  if (!data || !lines.length)
    return (
      <Panel title={title}>
        <div className="fl-empty">{emptyLabel}</div>
      </Panel>
    );
  const highest = peak && metricPeak(lines, peak);
  return (
    <TimeSeriesChart
      title={title}
      lines={lines}
      end={data.end}
      step={data.stepSec}
      range={data.range}
      cursor={cursor}
      formatValue={formatValue}
      zero
      complete={lines.every((line) => line.a.every((v) => v != null))}
      emptyLabel={emptyLabel}
      footer={
        highest && (
          <span>
            {highest.label} {formatValue(highest.value)}
          </span>
        )
      }
    />
  );
}
