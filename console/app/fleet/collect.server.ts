import {
  affectedReplicaSets,
  inventoryList,
  paths,
  project,
  type Read,
  type Source,
  type Resources,
  type Resource,
} from "./inventory.server";
import { emptyCluster, type Cluster, type State, type SourceTiming } from "./model";
import { inventoryReader } from "./read.server";
import { cache } from "./cache.server";

const extras = new Set<Source>([
  "Namespaces",
  "Volumes",
  "Buckets",
  "Services",
  "HTTPRoutes",
  "VPCs",
  "Attachments",
  "Transit",
  "VLANs",
  "Addresses",
  "Floating",
  "Forwards",
]);
type ListResult = { items: Resource[]; status: State; observed: number };
const lists = cache<ListResult>(512);

function failure(error: unknown, signal: AbortSignal) {
  return signal.aborted || /timeout|timed out/i.test(String(error))
    ? "timeout"
    : "unavailable";
}

async function lookupParents(
  c: Cluster,
  resources: Resources,
  read: Read,
  deadline: AbortSignal,
) {
  const owners = affectedReplicaSets(resources.Pods ?? []);
  if (!owners.size) return;
  const started = performance.now();
  const signal = AbortSignal.any([deadline, AbortSignal.timeout(1200)]);
  const transfer = { requests: 0, bytes: 0 };
  const get = inventoryReader(read, signal, transfer);
  // Bound fan-out during outages. Unresolved findings keep their ReplicaSet
  // name. The dashboard remains usable even without individual GET access.
  const queue = Array.from(owners).slice(0, 12);
  const parents: Resource[] = [];
  c.sources.ReplicaSets = queue.length < owners.size ? "unavailable" : "ok";
  async function worker() {
    while (queue.length && !signal.aborted) {
      const [key, uid] = queue.shift()!;
      const [ns, name] = key.split("/");
      try {
        const res = await get(
          "/apis/apps/v1/namespaces/" +
            encodeURIComponent(ns) +
            "/replicasets/" +
            encodeURIComponent(name),
        );
        if (res.status === 403 || res.status === 401) {
          c.sources.ReplicaSets = "forbidden";
          queue.length = 0;
          return;
        }
        if (!res.ok) {
          c.sources.ReplicaSets = "unavailable";
          continue;
        }
        const { metadata: m } = (await res.json()) as Resource;
        if (m.name !== name || m.namespace !== ns || (uid && uid !== m.uid)) {
          c.sources.ReplicaSets = "unavailable";
          continue;
        }
        parents.push({
          metadata: {
            name,
            namespace: ns,
            uid: m.uid,
            ownerReferences: m.ownerReferences,
          },
        });
      } catch (e) {
        c.sources.ReplicaSets = failure(e, signal);
      }
    }
  }
  await Promise.all([worker(), worker()]);
  if (signal.aborted && queue.length) c.sources.ReplicaSets = "timeout";
  c.timings.ReplicaSets = { ...transfer, ms: Math.round(performance.now() - started) };
  resources.ReplicaSets = parents;
}

type Options = {
  identity?: string;
  onNodes?: (preview: Cluster) => void;
  onCore?: (preview: Cluster) => void;
};

export async function inventory(id: string, read: Read, options: Options = {}) {
  const c = emptyCluster(id, Math.floor(Date.now() / 1000));
  const resources: Resources = {};
  const deadline = AbortSignal.timeout(7500);
  async function load(k: Source) {
    const started = performance.now();
    const transfer = { requests: 0, bytes: 0 };
    const timing: SourceTiming = (c.timings[k] = {
      ...transfer,
      ms: 0,
      observed: c.observed,
      cached: false,
    });
    try {
      const collect = async (): Promise<ListResult> => {
        const items: Resource[] = [];
        const status = await inventoryList(
          inventoryReader(read, deadline, transfer),
          k,
          (rows) => items.push(...rows),
        );
        return { items: status === "ok" ? items : [], status, observed: c.observed };
      };
      const result = options.identity
        ? lists(
            [options.identity, k],
            (r) =>
              r.status === "absent"
                ? 600_000
                : r.status === "ok" && extras.has(k)
                  ? 60_000
                  : 0,
            collect,
          )
        : { value: collect(), cached: false };
      const { items, status, observed } = await result.value;
      timing.cached = result.cached;
      timing.observed = observed;
      c.sources[k] = status;
      if (status === "ok") resources[k] = items;
    } catch (e) {
      c.sources[k] = failure(e, deadline);
    } finally {
      Object.assign(timing, transfer, { ms: Math.round(performance.now() - started) });
    }
  }
  await load("Nodes");
  if (c.sources.Nodes !== "ok") {
    if (options.identity && c.sources.Nodes === "forbidden")
      lists.invalidate(options.identity);
    return c;
  }
  function preview() {
    const partial = structuredClone(c);
    partial.pending = "inventory";
    project(partial, resources);
    return partial;
  }
  if (options.onNodes) options.onNodes(preview());
  const rest = (Object.keys(paths) as Source[]).filter(
    (k) => !["Nodes", "Pods", "PVCs"].includes(k),
  );
  async function worker() {
    while (rest.length) await load(rest.shift()!);
  }
  const pods = load("Pods");
  const core = Promise.all([pods, load("PVCs")]).then(() => {
    if (options.onCore) options.onCore(preview());
  });
  await Promise.all([
    pods.then(() => lookupParents(c, resources, read, deadline)),
    core.then(worker),
    worker(),
    worker(),
  ]);
  project(c, resources);
  return c;
}
