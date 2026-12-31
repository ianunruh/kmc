import type { CacheSummary } from "~/caches/inventory.server";
import { getClusterPrometheus } from "~/lib/k8s/cluster-config.server";
import { promEscapeLabel, promQueryRange, type PromRangeSample } from "./client.server";
import type { MetricsRange, MetricSeries } from "./types";

const ranges = {
  "1h": { hours: 1, stepSec: 15, window: "2m" },
  "6h": { hours: 6, stepSec: 60, window: "3m" },
  "24h": { hours: 24, stepSec: 300, window: "5m" },
};

type Target = Pick<CacheSummary, "cluster" | "namespace" | "name" | "kind" | "age">;
export function cacheSelector(cache: Target) {
  const endpoint = cache.kind === "Valkey" ? "valkey-metrics" : "metrics";
  return `namespace="${promEscapeLabel(cache.namespace)}",service="${promEscapeLabel(cache.name)}-metrics",endpoint="${endpoint}"`;
}

export function cacheHitRatio(hits: MetricSeries, misses: MetricSeries): MetricSeries {
  const byTime = new Map(misses.points.map((p) => [p.t, p.v]));
  return {
    id: "hitRatio",
    label: "Hit rate",
    points: hits.points.flatMap(({ t, v }) => {
      const missed = byTime.get(t);
      return missed != null && v + missed > 0 ? [{ t, v: (100 * v) / (v + missed) }] : [];
    }),
  };
}

export async function getCacheMetrics(cache: Target, range: MetricsRange) {
  const { hours, stepSec, window } = ranges[range];
  const end = Math.floor(Date.now() / 1000);
  const start = end - hours * 3600;
  const bounds = { range, start, end, stepSec };
  const client = getClusterPrometheus(cache.cluster);
  if (!client) return { ...bounds, configured: false } as const;
  const selector = cacheSelector(cache);
  const created = Date.parse(cache.age) / 1000;
  let partial = false;
  const query = (expr: string) =>
    promQueryRange(client, expr, start, end, stepSec).catch(() => {
      partial = true;
      return [];
    });
  const rate = (metric: string) =>
    query(`sum(rate(redis_${metric}_total{${selector}}[${window}]))`);
  function series(id: string, label: string, sample?: PromRangeSample): MetricSeries {
    return {
      id,
      label,
      points: (sample?.values ?? []).flatMap(([t, value]) => {
        const v = Number(value);
        if (t < created || !Number.isFinite(v)) return [];
        return [{ t, v }];
      }),
    };
  }
  const [gauges, commands, hits, misses, evictions, expired, input, output] =
    await Promise.all([
      query(
        `sum by (__name__) ({${selector},__name__=~"redis_(up|memory_used_bytes|memory_max_bytes|connected_clients|db_keys)"})`,
      ),
      rate("commands_processed"),
      rate("keyspace_hits"),
      rate("keyspace_misses"),
      rate("evicted_keys"),
      rate("expired_keys"),
      rate("net_input_bytes"),
      rate("net_output_bytes"),
    ]);
  const gauge = (id: string, label: string) =>
    series(
      id,
      label,
      gauges.find((g) => g.metric.__name__ === "redis_" + id),
    );
  const hitSeries = series("hits", "Hits", hits[0]);
  const missSeries = series("misses", "Misses", misses[0]);
  const metrics = {
    up: gauge("up", "Reachable nodes"),
    memory: gauge("memory_used_bytes", "Used"),
    max: gauge("memory_max_bytes", "Max memory"),
    clients: gauge("connected_clients", "Clients"),
    keys: gauge("db_keys", "Keys"),
    commands: series("commands", "Commands", commands[0]),
    hits: hitSeries,
    misses: missSeries,
    ratio: cacheHitRatio(hitSeries, missSeries),
    evictions: series("evictions", "Evicted", evictions[0]),
    expired: series("expired", "Expired", expired[0]),
    input: series("input", "Received", input[0]),
    output: series("output", "Sent", output[0]),
  };
  const empty = !Object.values(metrics).some((s) => s.points.length);
  if (partial && empty)
    return {
      ...bounds,
      configured: true,
      error: "Could not query cache metrics. Check the cluster’s Prometheus connection.",
    } as const;
  return {
    ...bounds,
    configured: true,
    metrics,
    partial,
    empty,
  } as const;
}

export type CacheMetricsSnapshot = Awaited<ReturnType<typeof getCacheMetrics>>;
