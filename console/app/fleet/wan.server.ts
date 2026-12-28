import { getClusterIdentity, listClusterIds } from "~/lib/k8s/cluster-config.server";
import type { PromInstantSample, PromMetric } from "~/lib/prometheus/client.server";
import type { Series, WanPath } from "./model";

const probes = 'job="blackbox-exporter",module="icmp"';
const selectors = [`${probes},path="wan",instance="1.1.1.1"`, `${probes},path="remote"`];
const labels = "path,instance,target_cluster";

export function wanQueries(step: number) {
  const select = (expr: (match: string) => string) =>
    "(" + selectors.map(expr).join(" or ") + ")";
  const success = select((match) => `probe_success{${match}}`);
  const rtt = select((match) => `probe_icmp_duration_seconds{${match},phase="rtt"}`);
  // Count actual scrapes in disjoint buckets, including short failures between
  // chart points. Group across exporter pod replacements for the same path.
  const count = (fn: string) =>
    `sum by (${labels}) ${select((match) => `${fn}(probe_success{${match}}[${step}s])`)}`;
  // Sample at the ServiceMonitor's 15s cadence. A failed ping has no RTT.
  const replies = `avg by (${labels}) (${rtt} > 0 and ignoring(phase) (${success} == 1))`;
  return {
    current: `${success} or ${rtt}`,
    range: {
      "WAN latency": `avg_over_time((${replies})[${step}s:15s]) * 1000`,
      "WAN probes": count("count_over_time"),
      "WAN successes": count("sum_over_time"),
    },
  };
}

export type WanHistory = Partial<
  Record<
    keyof ReturnType<typeof wanQueries>["range"],
    { metric: PromMetric; values: Series }[]
  >
>;

export function wanPaths(current: PromInstantSample[], history: WanHistory): WanPath[] {
  // The exporter may use a shorter target_cluster label than the KMC ID.
  const sites = new Map<string, string>();
  for (const id of listClusterIds()) {
    const server = getClusterIdentity(id)?.apiServer;
    if (server && URL.canParse(server)) sites.set(new URL(server).hostname, id);
  }
  const paths = new Map<string, WanPath>();
  function get(m: PromMetric) {
    const key = JSON.stringify([m.path, m.instance, m.target_cluster]);
    let row = paths.get(key);
    if (!row) {
      row = {
        path: m.path === "wan" ? "wan" : "remote",
        target:
          m.path === "wan"
            ? "Cloudflare"
            : (sites.get(m.instance) ?? m.target_cluster ?? m.instance),
        instance: m.instance,
        success: null,
        rtt: null,
        latency: [],
        errors: [],
        failed: null,
        probes: null,
      };
      paths.set(key, row);
    }
    return row;
  }

  for (const { metric, value } of current) {
    const row = get(metric);
    if (metric.phase === "rtt") {
      if (Number(value[1]) > 0) row.rtt = Number(value[1]) * 1000;
    } else {
      row.success = Number(value[1]) === 1;
    }
  }
  for (const { metric, values } of history["WAN latency"] ?? []) {
    get(metric).latency = values;
  }
  const successes = new Map(
    history["WAN successes"]?.map(({ metric, values }) => [get(metric), values]),
  );
  for (const { metric, values } of history["WAN probes"] ?? []) {
    const row = get(metric);
    const ok = successes.get(row);
    let failed = 0;
    let probes = 0;
    row.errors = values.map((count, i) => {
      const n = ok?.[i];
      if (count == null || count <= 0 || n == null || n < 0 || n > count) return null;
      failed += count - n;
      probes += count;
      return (100 * (count - n)) / count;
    });
    if (probes) {
      row.probes = probes;
      row.failed = failed;
    }
  }
  for (const row of paths.values()) {
    if (!row.success) row.rtt = null;
  }
  return [...paths.values()].sort((a, b) => a.target.localeCompare(b.target));
}
