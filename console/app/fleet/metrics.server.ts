import {
  promEscapeLabel,
  promQuery,
  promQueryRange,
  type PromClient,
  type PromRangeSample,
  type PromInstantSample,
} from "~/lib/prometheus/client.server";
import { cache } from "./cache.server";
import {
  backbonePaths,
  mapProbeQuery,
  probeQueries,
  wanPaths,
  type ProbeHistory,
} from "./icmp.server";
import type { NetworkView } from "./map-sites";
import type { Read } from "./inventory.server";
import {
  backboneSource,
  windows,
  type Cluster,
  type Metric,
  type WindowKey,
  type Tab,
  type Series,
} from "./model";

// The Prometheus registry token is a platform credential. Verify equivalent
// monitoring access as the request actor before making ANY platform queries.
async function accessReview(read: Read, resourceAttributes: Record<string, string>) {
  const res = await read("/apis/authorization.k8s.io/v1/selfsubjectaccessreviews", {
    method: "POST",
    body: JSON.stringify({
      apiVersion: "authorization.k8s.io/v1",
      kind: "SelfSubjectAccessReview",
      spec: { resourceAttributes },
    }),
  });
  if (!res.ok) return false;
  const review = await res.json();
  return (
    review.status?.allowed === true &&
    !review.status?.denied &&
    !review.status?.evaluationError
  );
}

export function canReadMonitoring(read: Read) {
  return accessReview(read, {
    namespace: "monitoring",
    group: "",
    resource: "services",
    subresource: "proxy",
    verb: "get",
  });
}

// Fleet verifies these list permissions by collecting inventory. Home needs
// the same visibility, but none of the node or pod objects.
export async function canReadMap(read: Read) {
  const checks = await Promise.all([
    accessReview(read, { group: "", resource: "nodes", verb: "list" }),
    accessReview(read, { group: "", resource: "pods", verb: "list" }),
    canReadMonitoring(read),
  ]);
  return checks.every(Boolean);
}

export function combine(
  rows: PromRangeSample[],
  end: number,
  range: WindowKey,
  expected: number,
) {
  const { step, seconds } = windows[range];
  const values: Series = Array(seconds / step + 1).fill(null);
  const counts = values.map(() => 0);
  for (const row of rows) {
    for (const [t, value] of row.values) {
      const i = (t - end + seconds) / step;
      if (
        i < 0 ||
        i >= values.length ||
        !Number.isInteger(i) ||
        !Number.isFinite(Number(value))
      )
        continue;
      values[i] = (values[i] ?? 0) + Number(value);
      counts[i]++;
    }
  }
  return values.map((v, i) => (counts[i] === expected ? v : null));
}
const label = (s: string) => '"' + promEscapeLabel(s) + '"';
const finite = (r: PromInstantSample) => Number.isFinite(Number(r.value[1]));
const reason = (err: unknown) =>
  err instanceof Error && /timeout|timed out/i.test(err.message)
    ? "timeout"
    : err instanceof Error && /HTTP 40[13]|redirected/.test(err.message)
      ? "forbidden"
      : "unavailable";

export function metricQueries(c: Cluster, view?: Tab) {
  // Node names are Kubernetes DNS names. Quote dots for RE2 before escaping the
  // PromQL string literal. Other node-exporter targets are outside this fleet.
  const names = label(c.workers.map((n) => n.name.replaceAll(".", "\\.")).join("|"));
  const worker = `node=~${names}`;
  const match = `{${worker},container!="",container!="POD"}`;
  const cpu =
    "node_namespace_pod_container:container_cpu_usage_seconds_total:sum_rate5m" + match;
  const ram = "node_namespace_pod_container:container_memory_working_set_bytes" + match;
  const net = ` * on(instance) group_left(nodename) max by(instance,nodename) (node_uname_info{job="node-exporter",nodename=~${names}})`;
  // The "physical" recording rules also count bond members, bridges and Calico
  // devices. Select one uplink per worker, preferring the bond even when idle.
  function uplink(direction: "receive" | "transmit") {
    const rate = (device: "bond0" | "ens18") =>
      `max by(nodename) (rate(node_network_${direction}_bytes_total{job="node-exporter",device="${device}"}[5m])${net})`;
    return `(${rate("bond0")} or on(nodename) ${rate("ens18")}) * 8 / 1e6`;
  }
  const range: Partial<Record<Metric, string>> = {
    raw: "max(ceph_cluster_total_used_raw_bytes) / 1099511627776",
  };
  const instant: Record<string, string> = {
    Ceph: '{__name__=~"ceph_cluster_total_bytes|ceph_health_status|ceph_cluster_by_class_total_(used_raw_)?bytes"}',
    Alerts:
      'count by (alertname,severity,namespace,pod,node,master,instance) (ALERTS{alertstate="firing",severity=~"warning|critical",alertname!~"Watchdog|InfoInhibitor"})',
  };
  if (c.sources.PVCs === "ok") {
    instant.Filesystems =
      'max by (__name__,namespace,persistentvolumeclaim) ({__name__=~"kubelet_volume_stats_(used|capacity)_bytes"})';
  }
  if (c.workers.length) {
    range.cpu = `sum by(node) (${cpu})`;
    range.ram = `sum by(node) (${ram}) / 1073741824`;
    range.cpuReq = `sum by(node) (cluster:namespace:pod_cpu:active:kube_pod_container_resource_requests{${worker}})`;
    range.ramReq = `sum by(node) (cluster:namespace:pod_memory:active:kube_pod_container_resource_requests{${worker}}) / 1073741824`;
    range.rx = uplink("receive");
    range.tx = uplink("transmit");
    instant.Bonds = `max by (nodename,master,stat,instance) (label_replace({__name__=~"node_bonding_active|node_bonding_slaves"},"stat","$1","__name__","(.*)")${net})`;
    instant.NamespaceCPU = `sum by(namespace) (${cpu})`;
    instant.NamespaceRAM = `sum by(namespace) (${ram}) / 1073741824`;
  }
  if (view) {
    if (view !== "Ownership") {
      delete instant.NamespaceCPU;
      delete instant.NamespaceRAM;
    }
    const visible: Record<Tab, Metric[]> = {
      Overview: ["cpu", "ram", "rx", "tx", "raw", "cpuReq", "ramReq"],
      Compute: ["cpu", "ram", "cpuReq", "ramReq"],
      Network: ["rx", "tx"],
      WAN: [],
      Backbone: [],
      Storage: ["raw"],
      Ownership: [],
      Health: [],
    };
    for (const metric of Object.keys(range) as Metric[]) {
      if (!visible[view].includes(metric)) delete range[metric];
    }
  }
  return { instant, range };
}

function storage(c: Cluster, rows: PromInstantSample[]) {
  const classes = new Map<string, { name: string; used: number; capacity: number }>();
  for (const { metric: m, value } of rows) {
    const n = Number(value[1]);
    if (m.__name__ === "ceph_health_status") {
      c.counts.cephHealth = Math.max(c.counts.cephHealth ?? 0, n);
    } else if (m.__name__ === "ceph_cluster_total_bytes") {
      c.counts.rawCapacity = Math.max(c.counts.rawCapacity ?? 0, n / 2 ** 40);
    } else if (m.device_class) {
      const row = classes.get(m.device_class) ?? {
        name: m.device_class,
        used: -1,
        capacity: -1,
      };
      const key = m.__name__.endsWith("used_raw_bytes") ? "used" : "capacity";
      row[key] = Math.max(row[key], n / 2 ** 40);
      classes.set(m.device_class, row);
    }
  }
  c.ceph = [...classes.values()].filter((v) => v.used >= 0 && v.capacity > 0);
  if (c.counts.cephHealth > 0)
    c.problems.push({
      level: c.counts.cephHealth > 1 ? "critical" : "warning",
      title: "Ceph health degraded",
      resource: "Ceph",
      evidence: "The Ceph health metric is nonzero.",
      action: "Review pool and OSD status before adding storage workloads.",
      tab: "Storage",
    });
}
function filesystems(c: Cluster, rows: PromInstantSample[]) {
  const claims = new Map(c.claims.map((p) => [p.namespace + "/" + p.name, p]));
  for (const { metric: m, value } of rows) {
    const claim = claims.get(m.namespace + "/" + m.persistentvolumeclaim);
    if (claim)
      claim[m.__name__.endsWith("_used_bytes") ? "used" : "capacity"] =
        Number(value[1]) / 2 ** 30;
  }
  const ranked = c.claims
    .filter((p) => p.capacity && p.used != null)
    .sort((a, b) => b.used! / b.capacity! - a.used! / a.capacity!);
  for (const p of ranked) {
    const ratio = p.used! / p.capacity!;
    if (ratio < 0.9) break;
    c.problems.push({
      level: ratio >= 0.97 ? "critical" : "warning",
      title: "Volume " + (ratio * 100).toFixed(1) + "% full",
      resource: p.namespace + "/" + p.name,
      evidence: `${p.used!.toFixed(1)} of ${p.capacity!.toFixed(1)} GiB used on the mounted filesystem.`,
      action: "Review growth, retention and expansion options.",
      tab: "Storage",
    });
  }
  return ranked[0];
}

export function linkAlerts(
  c: Cluster,
  bonds: PromInstantSample[],
  alerts: PromInstantSample[],
) {
  const remaining = new Set(alerts);
  for (const { metric: m, value } of bonds) {
    if (m.stat !== "node_bonding_slaves") continue;
    const node = c.workers.find((n) => n.name === m.nodename);
    const up = bonds.find(
      (r) =>
        r.metric.stat === "node_bonding_active" &&
        r.metric.nodename === m.nodename &&
        r.metric.master === m.master,
    );
    if (!node || !up) continue;
    const active = Number(up.value[1]),
      total = Number(value[1]);
    node.bonds.push({ name: m.master, active, total });
    if (active >= total) continue;
    // Deduplicate only when the alert has the same worker and bond identity.
    const related = alerts.filter(
      (a) =>
        a.metric.master === m.master &&
        (a.metric.node === node.name ||
          (m.instance && m.instance === a.metric.instance)) &&
        /Bond.*Degraded/.test(a.metric.alertname),
    );
    related.forEach((r) => remaining.delete(r));
    c.problems.push({
      level: active ? "warning" : "critical",
      title: "Degraded network bond",
      resource: node.name + " / " + m.master,
      evidence:
        `${active}/${total} members active. ` +
        related.map((a) => a.metric.alertname).join(", "),
      action: "Inspect inactive members and switch ports before further maintenance.",
      tab: "Network",
    });
  }
  for (const { metric: m, value } of remaining) {
    c.problems.push({
      level: m.severity === "critical" ? "critical" : "warning",
      title: m.alertname,
      resource:
        [m.node || m.namespace, m.master || m.pod].filter(Boolean).join("/") || c.id,
      evidence: value[1] + " firing alert(s) in Prometheus.",
      action: "Inspect the affected resource and alert labels in monitoring.",
      tab: "Health",
    });
  }
}

// Range results can be reused across inventory refreshes after a successful
// access check. Never reuse a sample for another evaluation minute.
const ranges = cache<PromRangeSample[]>(256);
const instants = cache<PromInstantSample[]>(256);

export function invalidateMetrics(identity: string) {
  ranges.invalidate(identity);
  instants.invalidate(identity);
}

export async function loadMapReadings(
  client: PromClient,
  identity: string,
  source: string,
  view: NetworkView,
) {
  const query = mapProbeQuery(view, source);
  const { value } = instants(
    [identity, client.url, query],
    () => 30_000,
    () => promQuery(client, query),
  );
  const samples = (await value).filter(finite);
  if (view === "backbone") {
    return backbonePaths(samples, {})
      .filter((p) => p.provider === "HE")
      .map(({ pop, success, rtt }) => ({ id: pop, success, rtt }));
  }
  return wanPaths(samples, {})
    .filter((p) => p.path === "remote")
    .map(({ success, rtt }) => ({ id: source, success, rtt }));
}

export async function loadMetrics(
  c: Cluster,
  client: PromClient,
  key: WindowKey,
  end: number,
  options?: { identity: string; complete: Promise<Cluster>; view: Tab },
) {
  const { seconds, step } = windows[key];
  const { instant, range } = metricQueries(c, options?.view);
  const results: Record<string, PromInstantSample[]> = {};
  const tasks: (() => Promise<void>)[] = [];
  function task(name: string, run: () => Promise<boolean>) {
    tasks.push(async () => {
      const started = performance.now();
      c.timings[name] = { ms: 0 };
      try {
        client.signal?.throwIfAborted();
        c.sources[name] = (await run()) ? "ok" : "empty";
      } catch (err) {
        c.sources[name] = client.signal?.aborted ? "timeout" : reason(err);
      } finally {
        c.timings[name].ms = Math.round(performance.now() - started);
      }
    });
  }
  function rangeQuery(
    name: string,
    expr: string,
    accept: (rows: PromRangeSample[]) => boolean,
    start = end - seconds,
  ) {
    task(name, async () => {
      const load = () => promQueryRange(client, expr, start, end, step);
      const result = options
        ? ranges(
            [options.identity, client.url, expr, key, end],
            (rows) => (rows.length ? 120_000 : 0),
            load,
          )
        : { value: load(), cached: false };
      c.timings[name].cached = result.cached;
      return accept(await result.value);
    });
  }
  function trend(metric: Metric, expr: string) {
    rangeQuery(metric, expr, (rows) => {
      const field =
        metric === "cpu"
          ? "cpuUsed"
          : metric === "ram"
            ? "ramUsed"
            : metric === "rx" || metric === "tx"
              ? metric
              : null;
      let current = 0;
      if (field) {
        for (const r of rows) {
          const n = c.workers.find(
            (w) => w.name === (r.metric.node ?? r.metric.nodename),
          );
          const last = r.values.at(-1);
          if (n && last?.[0] === end && Number.isFinite(Number(last[1]))) {
            n[field] = Number(last[1]);
            current++;
          }
        }
      }
      const expected =
        metric === "rx" || metric === "tx"
          ? current
          : metric === "raw" || metric === "volume"
            ? 1
            : c.workers.length;
      c.history[metric] = combine(rows, end, key, expected);
      return c.history[metric].at(-1) != null;
    });
  }
  for (const [k, q] of Object.entries(range)) trend(k as Metric, q);
  const probes: ProbeHistory = {};
  const probeView =
    options?.view === "WAN" || (options?.view === "Backbone" && c.id === backboneSource)
      ? options.view
      : null;
  if (probeView) {
    const queries = probeQueries(probeView, step);
    instant[probeView] = queries.current;
    for (const name of Object.keys(queries.range) as (keyof ProbeHistory)[]) {
      // Each ICMP point summarizes the preceding interval. The first one
      // ends one step into the window, not at the left boundary.
      rangeQuery(
        probeView + " " + name,
        queries.range[name],
        (rows) => {
          probes[name] = rows.map((row) => ({
            metric: row.metric,
            values: combine([row], end, key, 1).slice(1),
          }));
          return rows.length > 0;
        },
        end - seconds + step,
      );
    }
  }
  for (const [k, q] of Object.entries(instant)) {
    task(k, async () => {
      const load = () => promQuery(client, q, end);
      const result = options
        ? instants([options.identity, client.url, q, end], () => 30_000, load)
        : { value: load(), cached: false };
      c.timings[k].cached = result.cached;
      const rows = (await result.value).filter(finite);
      results[k] = rows;
      return !!rows.length || k === "Bonds" || k === "Alerts";
    });
  }
  async function work() {
    while (tasks.length) await tasks.shift()!();
  }
  await Promise.all([work(), work(), work()]);
  // Queries can run while controller, network and storage lists finish.
  // Wait for those lists before joining metrics to namespaces and claims.
  if (options) {
    const complete = await options.complete;
    const { workers, history, timings, sources } = c;
    c = structuredClone(complete);
    c.workers = workers;
    c.history = history;
    for (const name of Object.keys(timings)) {
      if (!(name in c.timings)) {
        c.timings[name] = timings[name];
        c.sources[name] = sources[name];
      }
    }
  }
  if (probeView === "WAN") c.wan = wanPaths(results.WAN ?? [], probes);
  if (probeView === "Backbone")
    c.backbone = backbonePaths(results.Backbone ?? [], probes);
  storage(c, results.Ceph ?? []);
  linkAlerts(c, results.Bonds ?? [], results.Alerts ?? []);
  for (const k of ["NamespaceCPU", "NamespaceRAM"]) {
    const usage = new Map(
      results[k]?.map((r) => [r.metric.namespace, Number(r.value[1])]),
    );
    for (const ns of c.namespaces)
      ns[k === "NamespaceCPU" ? "cpuUsed" : "ramUsed"] = usage.get(ns.name);
  }
  const top = filesystems(c, results.Filesystems ?? []);
  if (top && (!options || options.view === "Storage")) {
    c.volume = top.namespace + "/" + top.name;
    const match = `{namespace=${label(top.namespace)},persistentvolumeclaim=${label(top.name)}}`;
    trend(
      "volume",
      `max(kubelet_volume_stats_used_bytes${match} / kubelet_volume_stats_capacity_bytes${match}) * 100`,
    );
    await work();
  }
  return c;
}
