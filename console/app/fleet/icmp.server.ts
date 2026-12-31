import { getClusterIdentity, listClusterIds } from "~/lib/k8s/cluster-config.server";
import type { PromInstantSample, PromMetric } from "~/lib/prometheus/client.server";
import type { BackbonePath, Probe, Series, WanPath } from "./model";
import { backboneSites, fremont, type NetworkView } from "./map-sites";

const probes = 'job="blackbox-exporter",module="icmp"';

// Home needs only the visible links, without the ISP handoffs or Cloudflare.
export function mapProbeQuery(view: NetworkView, source: string) {
  const target =
    view === "backbone"
      ? `path="backbone",provider="HE",pop=~"${backboneSites.map((s) => s.pop).join("|")}"`
      : source === fremont.id
        ? 'path="remote",target_cluster="homelab"'
        : 'path="remote",target_cluster=~"prod|prod-sjc1"';
  const match = probes + "," + target;
  return `probe_success{${match}} or probe_icmp_duration_seconds{${match},phase="rtt"}`;
}

export function probeQueries(view: "WAN" | "Backbone", step: number) {
  const selectors =
    view === "WAN"
      ? [`${probes},path="wan",instance="1.1.1.1"`, `${probes},path="remote"`]
      : [`${probes},path="backbone"`];
  const labels =
    view === "WAN" ? "path,instance,target_cluster" : "path,instance,pop,provider";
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
      latency: `avg_over_time((${replies})[${step}s:15s]) * 1000`,
      probes: count("count_over_time"),
      successes: count("sum_over_time"),
    },
  };
}

export type ProbeHistory = Partial<
  Record<
    keyof ReturnType<typeof probeQueries>["range"],
    { metric: PromMetric; values: Series }[]
  >
>;

function probeRows(current: PromInstantSample[], history: ProbeHistory) {
  const paths = new Map<string, Probe & { metric: PromMetric }>();
  function get(m: PromMetric) {
    const key = JSON.stringify(
      m.path === "backbone"
        ? [m.path, m.instance, m.pop, m.provider]
        : [m.path, m.instance, m.target_cluster],
    );
    let row = paths.get(key);
    if (!row) {
      row = {
        metric: m,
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
  for (const { metric, values } of history.latency ?? []) {
    get(metric).latency = values;
  }
  const successes = new Map(
    history.successes?.map(({ metric, values }) => [get(metric), values]),
  );
  for (const { metric, values } of history.probes ?? []) {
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
  return [...paths.values()];
}

export function wanPaths(current: PromInstantSample[], history: ProbeHistory): WanPath[] {
  // The exporter may use a shorter target_cluster label than the KMC ID.
  const sites = new Map<string, string>();
  for (const id of listClusterIds()) {
    const server = getClusterIdentity(id)?.apiServer;
    if (server && URL.canParse(server)) sites.set(new URL(server).hostname, id);
  }
  return probeRows(current, history)
    .filter(({ metric }) => metric.path === "wan" || metric.path === "remote")
    .map<WanPath>(({ metric: m, ...probe }) => ({
      ...probe,
      path: m.path === "wan" ? "wan" : "remote",
      target:
        m.path === "wan"
          ? "Cloudflare"
          : (sites.get(m.instance) ?? m.target_cluster ?? m.instance),
    }))
    .sort((a, b) => a.target.localeCompare(b.target));
}

export function backbonePaths(
  current: PromInstantSample[],
  history: ProbeHistory,
): BackbonePath[] {
  return probeRows(current, history)
    .filter(({ metric }) => metric.path === "backbone" && metric.pop && metric.provider)
    .map(({ metric, ...probe }) => ({
      ...probe,
      pop: metric.pop,
      provider: metric.provider,
    }));
}
