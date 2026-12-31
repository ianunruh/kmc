import { getActor } from "~/lib/auth/actor.server";
import { getAuthMode } from "~/lib/auth/mode.server";
import { getClusterClients, listClusterIds } from "~/lib/k8s/clients.server";
import { getClusterPrometheus } from "~/lib/k8s/cluster-config.server";
import {
  emptyCluster,
  fleetView,
  forView,
  type Cluster,
  type Tab,
  type WindowKey,
} from "./model";
import { inventory } from "./collect.server";
import { fleetRead } from "./read.server";
import { cache } from "./cache.server";
import {
  canReadMap,
  canReadMonitoring,
  invalidateMetrics,
  loadMapReadings,
  loadMetrics,
} from "./metrics.server";
import { fremont, wanSites, type NetworkView } from "./map-sites";
import type { Read } from "./inventory.server";

export { inventory } from "./collect.server";

const inventories = cache<Cluster>(64);
const summaries = cache<Cluster>(64);

function invalidateMonitoring(identity: string) {
  summaries.invalidate(identity);
  invalidateMetrics(identity);
}

function clusterIdentity(id: string) {
  const actor = getActor();
  return JSON.stringify([getAuthMode(), actor?.user, actor?.groups, id]);
}

export async function networkMap(view: NetworkView) {
  const sources = view === "backbone" ? [fremont] : wanSites;
  const results = await Promise.all(
    sources.map(async ({ id }) => {
      try {
        const client = getClusterPrometheus(id);
        if (!client) return [];
        const identity = clusterIdentity(id);
        const read = fleetRead(getClusterClients(id).kc);
        const signal = AbortSignal.timeout(3500);
        if (!(await canReadMap((path, init) => read(path, { ...init, signal })))) {
          invalidateMonitoring(identity);
          return [];
        }
        return await loadMapReadings({ ...client, signal }, identity, id, view);
      } catch {
        // A missing or slow source must not hide the other direction or Home.
        return [];
      }
    }),
  );
  return { view, readings: results.flat() };
}

async function monitoring(
  identity: string,
  core: Cluster,
  complete: Promise<Cluster>,
  read: Read,
  view: Tab,
  range: WindowKey,
  end: number,
) {
  const started = performance.now();
  let status: Cluster["sources"][string] = "unavailable";
  try {
    const client = getClusterPrometheus(core.id);
    if (!client) status = "unconfigured";
    else if (core.sources.Pods !== "ok") status = core.sources.Pods;
    else if (!(await canReadMonitoring(read))) status = "forbidden";
    else {
      const c = await loadMetrics(
        structuredClone(core),
        { ...client, signal: AbortSignal.timeout(7500) },
        range,
        end,
        { identity, complete, view },
      );
      c.sources.Prometheus =
        c.wan?.length ||
        c.backbone?.length ||
        ["cpu", "ram", "raw", "rx", "tx", "Alerts"].some((k) => c.sources[k] === "ok")
          ? "ok"
          : "unavailable";
      c.timings.Prometheus = { ms: Math.round(performance.now() - started) };
      return c;
    }
  } catch (error) {
    status = /timed out|timeout/i.test(String(error)) ? "timeout" : "unavailable";
  }
  if (status === "forbidden") invalidateMonitoring(identity);
  const c = structuredClone(await complete);
  c.sources.Prometheus = status;
  c.timings.Prometheus = { ms: Math.round(performance.now() - started) };
  return c;
}

type Phase = "inventory" | "metrics";
function unavailable(id: string) {
  const c = emptyCluster(id, Math.floor(Date.now() / 1000));
  c.sources.Nodes = "unavailable";
  return c;
}

async function cluster(
  id: string,
  view: Tab,
  range: WindowKey,
  end: number,
  phase: Phase,
  preview?: (c: Cluster) => void,
): Promise<Cluster> {
  const identity = clusterIdentity(id);
  try {
    let reader: Read | undefined;
    const read: Read = (path, init) =>
      (reader ??= fleetRead(getClusterClients(id).kc))(path, init);
    let summary: ReturnType<typeof summaries> | undefined;
    function start(core: Cluster) {
      return summaries(
        [identity, core.observed, view, range, end],
        (c) => (c.sources.Prometheus === "ok" ? 20_000 : 5000),
        () => monitoring(identity, core, batch.value, read, view, range, end),
      );
    }
    const batch = inventories(
      [identity],
      (c) => (c.sources.Nodes === "ok" && c.sources.Pods === "ok" ? 20_000 : 3000),
      () =>
        inventory(id, read, {
          identity,
          onNodes: preview,
          onCore: (core) => {
            preview?.(core);
            summary = start(core);
          },
        }).catch(() => unavailable(id)),
    );
    const info = await batch.value;
    if (info.sources.Nodes !== "ok") {
      if (info.sources.Nodes === "forbidden") invalidateMonitoring(identity);
      return info;
    }
    summary ??= start(info);
    const partial = { ...info, pending: "metrics" as const };
    if (phase === "inventory" && !summary.ready) return partial;
    preview?.(partial);
    return {
      ...(await summary.value),
      cached: { inventory: batch.cached, metrics: summary.cached },
    };
  } catch {
    return unavailable(id);
  }
}

function windowKey(params: URLSearchParams): WindowKey {
  const key = params.get("range");
  return key === "6h" || key === "7d" ? key : "24h";
}

export async function fleetUpdate(id: string, params: URLSearchParams) {
  if (!listClusterIds().includes(id))
    throw new Response("Unknown fleet cluster", { status: 404 });
  const now = Math.floor(Date.now() / 60000) * 60;
  const end = Number(params.get("end"));
  if (end !== now && end !== now - 60)
    throw new Response("Expired fleet observation", { status: 400 });
  const view = fleetView(params);
  const result = await cluster(
    id,
    view,
    windowKey(params),
    end,
    params.get("phase") === "inventory" ? "inventory" : "metrics",
  );
  return forView(result, view);
}

export async function fleet(params: URLSearchParams) {
  const ids = [...new Set(listClusterIds())];
  const scope = params.get("cluster") || "";
  if (scope && !ids.includes(scope))
    throw new Response("Unknown fleet cluster", { status: 404 });
  const range = windowKey(params);
  const view = fleetView(params);
  const end = Math.floor(Date.now() / 60000) * 60;
  const requested = scope ? [scope] : ids;
  const clusters: Cluster[] = requested.map((id) => ({
    ...emptyCluster(id, 0),
    pending: "inventory",
  }));
  let offset = 0;
  async function next() {
    while (offset < requested.length) {
      const i = offset++;
      clusters[i] = await cluster(requested[i], view, range, end, "metrics", (c) => {
        clusters[i] = c;
      });
    }
  }
  // Return warm snapshots immediately. A cold dashboard gets a short head
  // start on SSR, then each unfinished cluster continues independently.
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all([next(), next(), next()]),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, 350);
    }),
  ]);
  clearTimeout(timer);
  return {
    clusters: clusters.map((c) => forView(c, view)),
    ids,
    scope,
    view,
    range,
    end,
    revision: Date.now(),
  };
}
