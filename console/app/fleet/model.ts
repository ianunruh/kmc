export const windows = {
  "6h": { seconds: 21600, step: 300 },
  "24h": { seconds: 86400, step: 900 },
  "7d": { seconds: 604800, step: 3600 },
};
export type WindowKey = keyof typeof windows;
export const tabs = [
  "Overview",
  "Compute",
  "Storage",
  "Network",
  "WAN",
  "Backbone",
  "Ownership",
  "Health",
] as const;
export type Tab = (typeof tabs)[number];
export type Metric = "cpu" | "ram" | "cpuReq" | "ramReq" | "raw" | "rx" | "tx" | "volume";
export type Series = (number | null)[];
export type Reading = number | null;
export const backboneSource = "prod-sjc1";
export type Probe = {
  instance: string;
  success: boolean | null;
  rtt: Reading;
  latency: Series;
  errors: Series;
  failed: Reading;
  probes: Reading;
};
export type WanPath = Probe & { path: "wan" | "remote"; target: string };
export type BackbonePath = Probe & { pop: string; provider: string };
export type Problem = {
  level: "warning" | "critical" | "review";
  title: string;
  resource: string;
  evidence: string;
  action: string;
  tab: Tab;
  href?: string;
};
export type Worker = {
  name: string;
  arch: string;
  cpu: number;
  ram: number;
  ready: boolean;
  cordoned: boolean;
  kvm: boolean;
  cpuReq: number;
  ramReq: number;
  largestRequest?: { namespace: string; cores: number };
  cpuUsed?: number;
  ramUsed?: number;
  rx?: number;
  tx?: number;
  bonds: { name: string; active: number; total: number }[];
};
export type Namespace = {
  name: string;
  owner?: string;
  pods: number;
  cpuReq: number;
  ramReq: number;
  cpuUsed?: number;
  ramUsed?: number;
  claims: number;
  blockGiB: number;
  db: number;
  buckets: number;
};
export type VM = {
  name: string;
  namespace: string;
  owner?: string;
  status: string;
  off: boolean;
};
export type Claim = {
  name: string;
  namespace: string;
  storage: string;
  requested: number;
  used?: number;
  capacity?: number;
};
export type State =
  | "ok"
  | "absent"
  | "forbidden"
  | "unavailable"
  | "unconfigured"
  | "timeout"
  | "empty";
export type SourceTiming = {
  ms: number;
  requests?: number;
  bytes?: number;
  cached?: boolean;
  observed?: number;
};
export type Cluster = {
  timings: Record<string, SourceTiming>;
  pending?: "inventory" | "metrics";
  cached?: { inventory: boolean; metrics: boolean };
  stale?: boolean;
  id: string;
  observed: number;
  sources: Record<string, State>;
  nodes: number;
  ready: number;
  workers: Worker[];
  namespaces: Namespace[];
  vms: VM[];
  claims: Claim[];
  problems: Problem[];
  counts: Record<string, number>;
  history: Partial<Record<Metric, Series>>;
  wan?: WanPath[];
  backbone?: BackbonePath[];
  ceph: { name: string; used: number; capacity: number }[];
  volume?: string;
};
export function emptyCluster(id: string, observed: number): Cluster {
  return {
    id,
    observed,
    sources: {},
    timings: {},
    nodes: 0,
    ready: 0,
    workers: [],
    namespaces: [],
    vms: [],
    claims: [],
    problems: [],
    counts: {},
    history: {},
    ceph: [],
  };
}
export function total(values: Reading[]): Reading {
  if (!values.length || values.some((v) => v == null || !Number.isFinite(v))) return null;
  return (values as number[]).reduce((sum, v) => sum + v, 0);
}
export function sum<T>(items: T[], get: (item: T) => number) {
  return items.reduce((acc, item) => acc + get(item), 0);
}
export function ratio(value: Reading, capacity: Reading) {
  return value == null || capacity == null || capacity <= 0 ? null : value / capacity;
}
export function last(c: Cluster, k: Metric) {
  return c.history[k]?.at(-1) ?? null;
}
export function slots(n: Worker, cores: number, ram: number) {
  if (!n.ready || n.cordoned || cores <= 0 || ram <= 0) return 0;
  return Math.max(
    0,
    Math.floor(
      Math.min((n.cpu - n.cpuReq + 1e-8) / cores, (n.ram - n.ramReq + 1e-8) / ram),
    ),
  );
}
export function vmPath(id: string, v: VM) {
  return "/vms/" + [id, v.namespace, v.name].map(encodeURIComponent).join("/");
}

export function summarize(clusters: Cluster[]) {
  const online = clusters.filter((c) => c.sources.Nodes === "ok");
  const workers = online.flatMap((c) => c.workers);
  const count = (source: string, key: string) =>
    total(online.map((c) => (c.sources[source] === "ok" ? (c.counts[key] ?? 0) : null)));
  const cacheCount = (key: "readyCaches" | "caches") =>
    total(
      online.map((c) =>
        c.sources.Deployments === "ok" &&
        (c.sources.Caches === "ok" || c.sources.Caches === "absent")
          ? (c.counts[key] ?? 0)
          : null,
      ),
    );
  const reading = (k: Metric) => total(online.map((c) => last(c, k)));
  const request = (key: "cpuReq" | "ramReq") =>
    online.length && online.every((c) => c.sources.Pods === "ok")
      ? sum(workers, (n) => n[key])
      : null;
  return {
    online,
    workers,
    count,
    cacheCount,
    reading,
    cpu: sum(workers, (n) => n.cpu),
    ram: sum(workers, (n) => n.ram),
    cpuReq: request("cpuReq"),
    ramReq: request("ramReq"),
    raw: reading("raw"),
    capacity: total(online.map((c) => c.counts.rawCapacity ?? null)),
    reporting: sum(workers, (n) => Number(n.rx != null && n.tx != null)),
    problems: online
      .flatMap((c) => c.problems.map((p) => ({ ...p, id: c.id })))
      .sort((a, b) => priority[a.level] - priority[b.level]),
  };
}
const priority = { critical: 0, warning: 1, review: 2 };

// Keep each percentage, its denominator and its sparkline on the same set
// of clusters. The full inventory remains available when no series report.
export function reportingScope(stats: ReturnType<typeof summarize>, metric: Metric) {
  const measured = stats.online.filter((c) => last(c, metric) != null);
  if (!measured.length || measured.length === stats.online.length) return stats;
  return summarize(measured);
}

// Missing optional CRDs and incomplete pod attribution belong in the source
// details. Neither invalidates capacity, workload counts or the pod findings.
export function coverageWarning(c: Cluster) {
  if (c.sources.Nodes && c.sources.Nodes !== "ok")
    return c.id + " unavailable · Nodes " + c.sources.Nodes;
  const failed = Object.entries(c.sources).filter(
    ([k, v]) => k !== "ReplicaSets" && v !== "ok" && v !== "absent",
  );
  if (!failed.length) return null;
  const [key, status] = failed.find(([k]) => k === "Prometheus") ?? failed[0];
  return c.id + " · " + key + " " + status;
}

export function fleetView(params: URLSearchParams): Tab {
  return tabs.find((t) => t.toLowerCase() === params.get("view")) ?? "Overview";
}

// Transfer detailed inventories only for views that actually render them.
export function forView(c: Cluster, view: Tab): Cluster {
  const owners = view === "Ownership" || view === "Health";
  return {
    ...c,
    namespaces: owners ? c.namespaces : [],
    vms: owners ? c.vms : [],
    claims: view === "Storage" ? c.claims : [],
  };
}

// Keep the last visible snapshot only during a same-scope refresh. Never
// combine a previous trend with different sample times or replay a denial.
export function refreshing(
  current: Cluster,
  previous: Cluster | undefined,
  revision: number,
): Cluster {
  if (
    !current.pending ||
    !previous ||
    previous.id !== current.id ||
    previous.pending ||
    previous.observed * 1000 < revision - 30_000 ||
    previous.sources.Nodes !== "ok" ||
    Object.values(current.sources).some((s) => s !== "ok" && s !== "absent") ||
    Object.values(previous.sources).includes("forbidden")
  )
    return current;
  return { ...previous, pending: current.pending, stale: true };
}
