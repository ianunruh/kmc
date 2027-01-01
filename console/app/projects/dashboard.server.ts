import {
  inventoryList,
  inventoryPages,
  project as projectInventory,
  type Read,
  type Resources,
  type Resource,
  type Source,
} from "~/fleet/inventory.server";
import { emptyCluster, type State } from "~/fleet/model";
import { fleetRead, inventoryReader } from "~/fleet/read.server";
import { getClusterClients, listClusterIds } from "~/lib/k8s/clients.server";
import { namespacePath, validateDns1123Label } from "~/lib/format";
import {
  KMC_BACKEND_LABEL_SELECTOR,
  KMC_HTTP_ROUTE_LABEL_SELECTOR,
  VM_ALLOWED_LABEL,
} from "~/lib/k8s/constants";
import { eventSortTime, mapEvent, type KubeEvent } from "~/lib/k8s/events.server";
import type { NamespaceQuota, ResourceEvent } from "~/lib/types";
import { isManagedQuota } from "~/namespaces/namespaces.server";
import { parseQuantity } from "~/namespaces/quantity";
import {
  QUOTA_WARNING_PERCENT,
  mapResourceQuota,
  type KubeResourceQuota,
} from "~/namespaces/quota";

const sources = [
  "VMs",
  "Pods",
  "PVCs",
  "Databases",
  "Volumes",
  "Buckets",
  "VPCs",
  "Routers",
  "HTTPRoutes",
  "Services",
  "Caches",
  "Deployments",
] as const satisfies Source[];

const selectors: Partial<Record<Source, string>> = {
  Services: KMC_BACKEND_LABEL_SELECTOR,
  HTTPRoutes: KMC_HTTP_ROUTE_LABEL_SELECTOR,
  Deployments: "app.kubernetes.io/name=valkey",
};

export async function loadProject(
  cluster: string,
  namespace: string,
  signal: AbortSignal,
) {
  if (!listClusterIds().includes(cluster) || validateDns1123Label(namespace))
    throw new Response("Unknown region or invalid project name", { status: 404 });
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(4500)]);
  const read = inventoryReader(fleetRead(getClusterClients(cluster).kc), deadline, {
    bytes: 0,
    requests: 0,
  });
  return projectDashboard(cluster, namespace, read);
}

// A failed second page invalidates that source, never report a partial count as exact.
async function stateOf(request: Promise<State>): Promise<State> {
  return request.catch(() => "unavailable" as const);
}

function requests(rows: Resource[] | undefined, type: "cpu" | "memory" | "storage") {
  if (!rows) return null;
  let total = 0;
  for (const row of rows) {
    const { spec, status } = row;
    if (
      type !== "storage" &&
      (status?.phase === "Failed" || status?.phase === "Succeeded")
    )
      continue;
    const containers = type === "storage" ? [spec] : (spec?.containers ?? []);
    for (const container of containers) {
      const value = parseQuantity(container?.resources?.requests?.[type] ?? "0");
      if (value == null) return null;
      total += value;
    }
  }
  return type === "cpu" ? String(Math.round(total * 1000) / 1000) : String(total);
}

type ProjectEvent = ResourceEvent & { id: string };
const newest = (a: ResourceEvent, b: ResourceEvent) =>
  eventSortTime(b) - eventSortTime(a);

export async function projectDashboard(cluster: string, namespace: string, read: Read) {
  const base = "/api/v1/namespaces/" + encodeURIComponent(namespace);
  const inventory = emptyCluster(cluster, Date.now());
  const { sources: states, counts } = inventory;
  const resources: Resources = {};
  const quotas: NamespaceQuota[] = [];
  const recent: ProjectEvent[] = [];
  const warnings: ProjectEvent[] = [];

  // Namespace GET can be forbidden even when namespaced lists are authorized.
  const identity = read(base)
    .then(async (res) => {
      if (res.status === 404) return "missing";
      if (!res.ok) return "unknown";
      const ns = (await res.json()) as { metadata?: { labels?: Record<string, string> } };
      return ns.metadata?.labels?.[VM_ALLOWED_LABEL] === "true" ? "managed" : "other";
    })
    .catch(() => "unknown");

  const events = stateOf(
    inventoryPages<KubeEvent>(read, base + "/events", (rows) => {
      for (const row of rows) {
        if (row.metadata?.namespace !== namespace) continue;
        const event = {
          ...mapEvent(row),
          id: row.metadata.name ?? row.metadata.creationTimestamp ?? "",
        };
        recent.push(event);
        if (event.type === "Warning") warnings.push(event);
      }
      recent.sort(newest).splice(10);
      warnings.sort(newest).splice(10);
    }),
  );
  const limits = stateOf(
    inventoryPages<KubeResourceQuota>(read, base + "/resourcequotas", (rows) => {
      for (const row of rows) {
        if (row.metadata?.namespace === namespace)
          quotas.push(mapResourceQuota(row, isManagedQuota(row)));
      }
    }),
  );
  const reads = sources.map(async (source) => {
    const rows: Resource[] = [];
    states[source] = await stateOf(
      inventoryList(read, source, (page) => rows.push(...page), {
        namespace,
        selector: selectors[source],
      }),
    );
    if (states[source] === "ok") resources[source] = rows;
  });

  const [kind, eventState, quotaState] = await Promise.all([
    identity,
    events,
    limits,
    ...reads,
  ] as const);
  if (kind === "missing") throw new Response("Project no longer exists", { status: 404 });
  projectInventory(inventory, resources);
  if (quotaState === "ok") {
    for (const quota of quotas) {
      for (const row of quota.resources) {
        if (row.percent == null || row.percent < QUOTA_WARNING_PERCENT) continue;
        const full = row.percent >= 100;
        inventory.problems.push({
          level: full ? "critical" : "warning",
          title: row.label + (full ? " quota reached" : " quota nearly full"),
          resource: quota.name,
          evidence: Math.floor(row.percent) + "% used",
          action: "Free capacity or review the project limits.",
          tab: "Health",
          href:
            kind === "managed" ? namespacePath({ cluster, name: namespace }) : undefined,
        });
      }
    }
  }
  quotas.sort(
    (a, b) =>
      Number(b.managedByKmc) - Number(a.managedByKmc) || a.name.localeCompare(b.name),
  );
  const count = (source: Source, name: string) =>
    states[source] === "ok" ? (counts[name] ?? 0) : null;
  const failures = sources.filter(
    (s) => states[s] === "forbidden" || states[s] === "unavailable",
  );
  const checks = ["Pods", "PVCs", "VMs", "Databases", "Caches", "Deployments", "Routers"];
  const problems = inventory.problems.sort((a, b) => {
    const priority = { critical: 0, warning: 1, review: 2 };
    return priority[a.level] - priority[b.level] || a.resource.localeCompare(b.resource);
  });
  return {
    cluster,
    namespace,
    observed: inventory.observed,
    managed: kind === "managed",
    counts: {
      "/vms": count("VMs", "vms"),
      "/dev-boxes": resources.VMs?.filter((r) => r.devBox).length ?? null,
      "/databases": count("Databases", "db"),
      "/caches":
        states.Deployments === "ok" && ["ok", "absent"].includes(states.Caches)
          ? (counts.caches ?? 0)
          : null,
      "/datavolumes": count("Volumes", "volumes"),
      "/object-storage": count("Buckets", "buckets"),
      "/vpcs": count("VPCs", "VPCs"),
      "/routers": count("Routers", "routers"),
      "/http-routes": count("HTTPRoutes", "routes"),
      "/load-balancers": count("Services", "lb"),
    },
    denied: failures.filter((s) => states[s] === "forbidden"),
    unavailable: failures.filter((s) => states[s] === "unavailable"),
    healthPartial: quotaState !== "ok" || failures.some((s) => checks.includes(s)),
    problems: problems.slice(0, 20),
    problemCount: problems.length,
    requests: {
      cpu: requests(resources.Pods, "cpu"),
      memory: requests(resources.Pods, "memory"),
      storage: requests(resources.PVCs, "storage"),
    },
    quotaState,
    quotas: quotaState === "ok" ? quotas : [],
    eventState,
    recent: eventState === "ok" ? recent : [],
    warnings: eventState === "ok" ? warnings : [],
  };
}

export type ProjectDashboardData = Awaited<ReturnType<typeof projectDashboard>>;
