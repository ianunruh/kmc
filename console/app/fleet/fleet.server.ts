import { getActor } from "~/lib/auth/actor.server";
import { getAuthMode } from "~/lib/auth/mode.server";
import { getClusterClients, k8sFetch, listClusterIds } from "~/lib/k8s/clients.server";
import { getClusterPrometheus } from "~/lib/k8s/cluster-config.server";
import { emptyCluster, type Cluster, type WindowKey } from "./model";
import {
  inventoryList,
  paths,
  project,
  type Read,
  type Source,
  type Resource,
} from "./inventory.server";
import { canReadMonitoring, loadMetrics } from "./metrics.server";

// Keep in-flight reads and short-lived projections isolated by effective identity.
// Evict old entries even if a large number of users/cluster selections arrive.
function cache<T>(ttl: number) {
  const entries = new Map<string, { until: number; value: Promise<T> }>();
  return (key: string, load: () => Promise<T>) => {
    const now = Date.now();
    const hit = entries.get(key);
    if (hit && hit.until > now) return hit.value;
    for (const [id, entry] of entries) if (entry.until <= now) entries.delete(id);
    if (entries.size >= 64) entries.delete(entries.keys().next().value!);
    const value = load().catch((err) => {
      if (entries.get(key)?.value === value) entries.delete(key);
      throw err;
    });
    entries.set(key, { until: now + ttl, value });
    return value;
  };
}
const inventoryCache = cache<Cluster>(20_000);
const summaryCache = cache<Cluster>(20_000);

export async function inventory(id: string, read: Read) {
  const c = emptyCluster(id, Math.floor(Date.now() / 1000));
  const resources: Partial<Record<Source, Resource[]>> = {};
  const deadline = AbortSignal.timeout(7500);
  async function load(k: Source) {
    try {
      deadline.throwIfAborted();
      const items: Resource[] = [];
      const status = await inventoryList(
        (path) => read(path, { signal: deadline }),
        k,
        (rows) => items.push(...rows),
      );
      c.sources[k] = status;
      if (status === "ok") resources[k] = items;
    } catch (e) {
      c.sources[k] =
        deadline.aborted || /timed out/i.test(String(e)) ? "timeout" : "unavailable";
    }
  }
  await load("Nodes");
  if (c.sources.Nodes !== "ok") return c;
  const queue = (Object.keys(paths) as Source[]).filter((k) => k !== "Nodes");
  async function worker() {
    while (queue.length) await load(queue.shift()!);
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  project(c, resources);
  return c;
}

async function cluster(id: string, range: WindowKey, end: number) {
  const actor = getActor();
  const identity = JSON.stringify([getAuthMode(), actor?.user, actor?.groups, id]);
  try {
    const { kc } = getClusterClients(id);
    const read: Read = (path, init) =>
      k8sFetch(
        kc,
        path,
        { ...init, signal: init?.signal ?? AbortSignal.timeout(3500) },
        3500,
      );
    const info = await inventoryCache(identity, () => inventory(id, read));
    if (info.sources.Nodes !== "ok") return info;
    return await summaryCache(
      JSON.stringify([identity, info.observed, range, end]),
      async () => {
        const c = structuredClone(info);
        const client = getClusterPrometheus(id);
        if (!client) {
          c.sources.Prometheus = "unconfigured";
          return c;
        }
        try {
          if (c.sources.Pods !== "ok" || !(await canReadMonitoring(read))) {
            c.sources.Prometheus = "forbidden";
            return c;
          }
          await loadMetrics(
            c,
            { ...client, signal: AbortSignal.timeout(7500) },
            range,
            end,
          );
          c.sources.Prometheus = ["cpu", "ram", "raw", "rx", "tx", "Alerts"].some(
            (k) => c.sources[k] === "ok",
          )
            ? "ok"
            : "unavailable";
        } catch {
          c.sources.Prometheus = "unavailable";
        }
        return c;
      },
    );
  } catch {
    const c = emptyCluster(id, Math.floor(Date.now() / 1000));
    c.sources.Nodes = "unavailable";
    return c;
  }
}

export async function fleet(params: URLSearchParams) {
  const ids = [...new Set(listClusterIds())];
  const scope = params.get("cluster") || "";
  if (scope && !ids.includes(scope))
    throw new Response("Unknown fleet cluster", { status: 404 });
  const window = params.get("range");
  const range: WindowKey = window === "6h" || window === "7d" ? window : "24h";
  const end = Math.floor(Date.now() / 60000) * 60;
  const requested = scope ? [scope] : ids;
  const clusters: Cluster[] = [];
  let offset = 0;
  async function next() {
    while (offset < requested.length) {
      const i = offset++;
      clusters[i] = await cluster(requested[i], range, end);
    }
  }
  await Promise.all([next(), next(), next()]);
  return { clusters, ids, scope, range, end };
}
