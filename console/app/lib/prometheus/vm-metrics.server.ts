import { getClusterPrometheus } from "~/lib/k8s/cluster-config.server";
import type { ClusterId } from "~/lib/types";
import {
  promEscapeLabel,
  promQuery,
  promQueryRange,
  type PromRangeSample,
} from "./client.server";
import type { MetricsRange, SeriesPoint, VmMetricsSnapshot } from "./types";

export type { MetricsRange, MetricSeries, SeriesPoint, VmMetricsSnapshot } from "./types";
export { METRICS_RANGES } from "./types";

const RANGE_CONFIG: Record<
  MetricsRange,
  { durationSec: number; stepSec: number; rateWindow: string }
> = {
  "1h": { durationSec: 3600, stepSec: 15, rateWindow: "1m" },
  "6h": { durationSec: 6 * 3600, stepSec: 60, rateWindow: "2m" },
  "24h": { durationSec: 24 * 3600, stepSec: 5 * 60, rateWindow: "5m" },
};

export function parseMetricsRange(raw: string | null | undefined): MetricsRange {
  if (raw === "1h" || raw === "6h" || raw === "24h") return raw;
  return "1h";
}

function vmSelector(namespace: string, name: string): string {
  return `namespace="${promEscapeLabel(namespace)}",name="${promEscapeLabel(name)}"`;
}

function sumSeries(samples: PromRangeSample[] = []): SeriesPoint[] {
  const byT = new Map<number, number>();
  for (const s of samples) {
    for (const [t, v] of s.values) {
      const value = Number(v);
      if (!Number.isFinite(value)) continue;
      const key = Math.floor(t);
      byT.set(key, (byT.get(key) ?? 0) + value);
    }
  }
  return [...byT.entries()].sort((a, b) => a[0] - b[0]).map(([t, v]) => ({ t, v }));
}

function lastValue(points: SeriesPoint[]): number | undefined {
  if (!points.length) return undefined;
  return points[points.length - 1]!.v;
}

function emptyCharts(): VmMetricsSnapshot["charts"] {
  return { cpu: [], memory: [], network: [], disk: [] };
}

/**
 * Fetch VM-level KubeVirt metrics from the cluster's Prometheus (if configured).
 * Safe to call when prometheus is not configured — returns configured:false.
 */
export async function getVmMetrics(opts: {
  cluster: ClusterId;
  namespace: string;
  name: string;
  range?: MetricsRange;
  summaryOnly?: boolean;
}): Promise<VmMetricsSnapshot> {
  const range = opts.range ?? "1h";
  const cfg = RANGE_CONFIG[range];
  const end = Math.floor(Date.now() / 1000);
  const start = end - cfg.durationSec;

  const base: VmMetricsSnapshot = {
    configured: false,
    range,
    stepSec: cfg.stepSec,
    start,
    end,
    empty: true,
    current: {},
    charts: emptyCharts(),
  };

  const prom = getClusterPrometheus(opts.cluster);
  if (!prom) {
    return base;
  }
  base.configured = true;

  const sel = vmSelector(opts.namespace, opts.name);
  const rw = cfg.rateWindow;

  const summaryQueries = {
    cpu: `sum(rate(kubevirt_vmi_cpu_usage_seconds_total{${sel}}[${rw}]))`,
    memUsed: `kubevirt_vmi_memory_used_bytes{${sel}}`,
    memResident: `kubevirt_vmi_memory_resident_bytes{${sel}}`,
  };
  const queries = {
    ...summaryQueries,
    memAvailable: `kubevirt_vmi_memory_available_bytes{${sel}}`,
    memDomain: `kubevirt_vmi_memory_domain_bytes{${sel}}`,
    netRx: `sum(rate(kubevirt_vmi_network_receive_bytes_total{${sel}}[${rw}]))`,
    netTx: `sum(rate(kubevirt_vmi_network_transmit_bytes_total{${sel}}[${rw}]))`,
    diskRead: `sum(rate(kubevirt_vmi_storage_read_traffic_bytes_total{${sel}}[${rw}]))`,
    diskWrite: `sum(rate(kubevirt_vmi_storage_write_traffic_bytes_total{${sel}}[${rw}]))`,
  };

  try {
    const rangeResults = await Promise.all(
      Object.entries(opts.summaryOnly ? summaryQueries : queries).map(
        async ([key, query]) => {
          try {
            const result = await promQueryRange(prom, query, start, end, cfg.stepSec);
            return [key, result] as const;
          } catch (err) {
            // A failed query shouldn't hide the other series.
            base.error ??= err instanceof Error ? err.message : String(err);
            return [key, []] as const;
          }
        },
      ),
    );

    const byKey: Partial<Record<keyof typeof queries, PromRangeSample[]>> =
      Object.fromEntries(rangeResults);

    const cpuPoints = sumSeries(byKey.cpu);
    const memUsed = sumSeries(byKey.memUsed);
    const memResident = sumSeries(byKey.memResident);
    base.current = {
      cpuCores: lastValue(cpuPoints),
      memoryUsedBytes: lastValue(memUsed),
      memoryResidentBytes: lastValue(memResident),
    };
    const cpu = cpuPoints.length ? [{ id: "cpu", label: "CPU", points: cpuPoints }] : [];
    const memory = [
      { id: "used", label: "Used", points: memUsed },
      { id: "resident", label: "Resident", points: memResident },
    ].filter((series) => series.points.length);
    if (opts.summaryOnly) {
      // Match usageLabels' used → resident fallback using the samples already fetched.
      base.charts.cpu = cpu;
      base.charts.memory = memory.slice(0, 1);
      base.empty = !cpu.length && !memory.length;
      return base;
    }

    const memAvailable = sumSeries(byKey.memAvailable);
    const memDomain = sumSeries(byKey.memDomain);
    const netRx = sumSeries(byKey.netRx);
    const netTx = sumSeries(byKey.netTx);
    const diskRead = sumSeries(byKey.diskRead);
    const diskWrite = sumSeries(byKey.diskWrite);

    let node: string | undefined = byKey.memResident?.[0]?.metric?.node;
    if (!node && !base.error) {
      try {
        const instant = await promQuery(prom, queries.memResident);
        node = instant[0]?.metric?.node;
      } catch {
        // node is optional
      }
    }

    base.current = {
      ...base.current,
      memoryAvailableBytes: lastValue(memAvailable),
      memoryDomainBytes: lastValue(memDomain),
      networkReceiveBytesPerSec: lastValue(netRx),
      networkTransmitBytesPerSec: lastValue(netTx),
      diskReadBytesPerSec: lastValue(diskRead),
      diskWriteBytesPerSec: lastValue(diskWrite),
      node,
    };
    base.charts = {
      cpu,
      memory: [
        ...memory,
        { id: "available", label: "Available", points: memAvailable },
        { id: "domain", label: "Domain", points: memDomain },
      ].filter((s) => s.points.length > 0),
      network: [
        { id: "rx", label: "Receive", points: netRx },
        { id: "tx", label: "Transmit", points: netTx },
      ].filter((s) => s.points.length > 0),
      disk: [
        { id: "read", label: "Read", points: diskRead },
        { id: "write", label: "Write", points: diskWrite },
      ].filter((s) => s.points.length > 0),
    };
    base.empty = Object.values(base.charts).every((series) => series.length === 0);
    return base;
  } catch (err) {
    base.error = err instanceof Error ? err.message : String(err);
    base.empty = true;
    return base;
  }
}
