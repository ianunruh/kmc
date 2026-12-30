import type { ReactNode } from "react";
import {
  TimeSeriesChart,
  useChartCursor,
  type ChartControl,
} from "~/ui/time-series-chart";
import { fmt, type Scope } from "./ui";
import {
  windows,
  total,
  reportingScope,
  type Metric,
  type Series,
  type Cluster,
} from "./model";

export { Spark, seriesColor } from "~/ui/time-series-chart";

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
export function summed(clusters: Cluster[], key: Metric) {
  const a = clusters.map((c) => c.history[key]);
  const length = Math.max(...a.map((row) => row?.length ?? 0), 0);
  return Array.from({ length }, (_, i) => total(a.map((row) => row?.[i] ?? null)));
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
  const cursor = useChartCursor();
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
  cursor,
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
  cursor: ChartControl;
  zero: boolean;
  precision: number;
  complete: boolean;
  peak: number;
  peakLabel: string;
  actions?: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <TimeSeriesChart
      title={title}
      unit={unit}
      lines={lines}
      cursor={cursor}
      range={scope.range}
      step={windows[scope.range].step}
      end={scope.end}
      zero={zero}
      complete={complete}
      formatValue={(value) => fmt(value, precision)}
      formatTick={(value, span) => fmt(value, span < 1 ? 3 : precision)}
      actions={actions}
      emptyLabel={
        scope.clusters.some((c) => c.pending)
          ? "Loading trends…"
          : "No trend samples for this scope."
      }
      footer={
        <>
          {Number.isFinite(peak) && (
            <span>
              {peakLabel} {fmt(peak, precision)} {unit}
            </span>
          )}
          {footer}
        </>
      }
    />
  );
}
