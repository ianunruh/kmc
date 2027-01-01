import type { K8sRequestInit } from "~/lib/k8s/clients.server";
import {
  cacheStatus,
  isValkeyDeployment,
  type Deployment,
} from "~/caches/inventory.server";
import { cachePath } from "~/caches/options";
import {
  KMC_ANN_OWNER,
  KMC_LABEL_RESOURCE,
  KMC_RESOURCE_DEVBOX,
  CAPI_VERSION,
  CAPI_VERSION_FALLBACK,
} from "~/lib/k8s/constants";
import { KMC_API } from "~/lib/k8s/networking-cr.server";
import { parseQuantity } from "~/namespaces/quantity";
import { vmPath, type Cluster, type Namespace, type Problem } from "./model";

const network = "/apis/" + KMC_API + "/";
export const paths = {
  Nodes: "/api/v1/nodes",
  Pods: "/api/v1/pods",
  Namespaces: "/api/v1/namespaces",
  VMs: "/apis/kubevirt.io/v1/virtualmachines",
  Deployments: "/apis/apps/v1/deployments",
  StatefulSets: "/apis/apps/v1/statefulsets",
  DaemonSets: "/apis/apps/v1/daemonsets",
  PVCs: "/api/v1/persistentvolumeclaims",
  Databases: "/apis/postgresql.cnpg.io/v1/clusters",
  Caches: "/apis/hyperspike.io/v1/valkeys",
  Guests: "/apis/cluster.x-k8s.io/" + CAPI_VERSION + "/clusters",
  Volumes: "/apis/cdi.kubevirt.io/v1beta1/datavolumes",
  Buckets: "/apis/objectbucket.io/v1alpha1/objectbucketclaims",
  Services: "/api/v1/services",
  HTTPRoutes: "/apis/gateway.networking.k8s.io/v1/httproutes",
  VPCs: network + "vpcs",
  Routers: network + "routers",
  Attachments: network + "routerattachments",
  Transit: network + "transitgateways",
  VLANs: network + "vlanpools",
  Addresses: network + "ipaddresses",
  Floating: network + "floatingips",
  Forwards: network + "portforwards",
};
export type Source = keyof typeof paths;
export type Read = (path: string, init?: K8sRequestInit) => Promise<Response>;
export type Condition = { type: string; status: string; reason?: string };
type Requests = { requests?: Record<string, string> };
// Only fields used by the projections. API objects, pod specs and arbitrary annotations
// never enter the response or the cache.
export type Resource = {
  devBox?: boolean;
  cacheState?: ReturnType<typeof cacheStatus>;
  metadata: {
    name: string;
    generation?: number;
    uid?: string;
    namespace?: string;
    labels?: Record<string, string>;
    annotations?: Record<string, string>;
    deletionTimestamp?: string;
    ownerReferences?: {
      name: string;
      kind: string;
      uid?: string;
      controller?: boolean;
    }[];
  };
  spec?: {
    template?: Deployment["spec"]["template"];
    unschedulable?: boolean;
    nodeName?: string;
    replicas?: number;
    paused?: boolean;
    type?: string;
    running?: boolean;
    runStrategy?: string;
    storageClassName?: string;
    resources?: Requests;
    containers?: { resources?: Requests }[];
    instances?: number;
  };
  status?: {
    observedGeneration?: number;
    phase?: string;
    printableStatus?: string;
    vmName?: string;
    ready?: boolean;
    readyInstances?: number;
    readyReplicas?: number;
    desiredNumberScheduled?: number;
    numberReady?: number;
    available?: number;
    allocated?: number;
    conditions?: Condition[];
    allocatable?: Record<string, string>;
    parents?: { conditions?: Condition[] }[];
    loadBalancer?: { ingress?: unknown[] };
    containerStatuses?: { state?: { waiting?: { reason?: string } } }[];
    initContainerStatuses?: { state?: { waiting?: { reason?: string } } }[];
  };
};
// Discard managed fields, templates, env, annotations and status details
// before fetching another page. Never retain whole objects in the cache.
function compact(
  { metadata: m, spec: s, status: t }: Resource,
  source: Source,
): Resource {
  const owner = m.annotations?.[KMC_ANN_OWNER];
  return {
    devBox:
      (source === "VMs" && m.labels?.[KMC_LABEL_RESOURCE] === KMC_RESOURCE_DEVBOX) ||
      undefined,
    cacheState:
      source === "Caches"
        ? cacheStatus(m, t)
        : source === "Deployments" && isValkeyDeployment({ metadata: m, spec: s })
          ? cacheStatus(m, t, s?.replicas ?? 1)
          : undefined,
    metadata: {
      name: m.name,
      namespace: m.namespace,
      uid: m.uid,
      deletionTimestamp: m.deletionTimestamp,
      labels: source === "Nodes" ? m.labels : undefined,
      ownerReferences: source === "Pods" ? m.ownerReferences : undefined,
      annotations: owner ? { [KMC_ANN_OWNER]: owner } : undefined,
    },
    spec: s && {
      unschedulable: s.unschedulable,
      nodeName: s.nodeName,
      replicas: s.replicas,
      paused: s.paused,
      type: s.type,
      running: s.running,
      runStrategy: s.runStrategy,
      storageClassName: s.storageClassName,
      resources: s.resources && { requests: s.resources.requests },
      containers: s.containers?.map(({ resources }) => ({
        resources: { requests: resources?.requests },
      })),
      instances: s.instances,
    },
    status: t && {
      phase: t.phase,
      printableStatus: t.printableStatus,
      vmName: t.vmName,
      ready: t.ready,
      readyInstances: t.readyInstances,
      readyReplicas: t.readyReplicas,
      desiredNumberScheduled: t.desiredNumberScheduled,
      numberReady: t.numberReady,
      available: t.available,
      allocated: t.allocated,
      conditions: t.conditions?.map(({ type, status }) => ({ type, status })),
      allocatable: t.allocatable,
      parents: source === "HTTPRoutes" ? t.parents : undefined,
      loadBalancer: source === "Services" ? t.loadBalancer : undefined,
      containerStatuses: t.containerStatuses?.map(({ state }) => ({
        state: { waiting: state?.waiting },
      })),
      initContainerStatuses: t.initContainerStatuses?.map(({ state }) => ({
        state: { waiting: state?.waiting },
      })),
    },
  };
}

const optional = new Set<Source>([
  "VMs",
  "Databases",
  "Caches",
  "Guests",
  "Volumes",
  "Buckets",
  "HTTPRoutes",
  "VPCs",
  "Routers",
  "Attachments",
  "Transit",
  "VLANs",
  "Addresses",
  "Floating",
  "Forwards",
]);

export async function inventoryList(
  read: Read,
  source: Source,
  consume: (rows: Resource[]) => void,
  scope?: { namespace: string; selector?: string },
) {
  let path = paths[source];
  if (scope) {
    const split = path.lastIndexOf("/");
    path =
      path.slice(0, split) +
      "/namespaces/" +
      encodeURIComponent(scope.namespace) +
      path.slice(split);
  }
  return inventoryPages<Resource>(
    read,
    path,
    (items) => {
      const rows = scope
        ? items.filter((r) => r.metadata.namespace === scope.namespace)
        : items;
      consume(rows.map((item) => compact(item, source)));
    },
    {
      optional: optional.has(source),
      selector: scope?.selector,
      fallback:
        source === "Guests"
          ? path.replace(CAPI_VERSION, CAPI_VERSION_FALLBACK)
          : undefined,
    },
  );
}

export async function inventoryPages<T>(
  read: Read,
  path: string,
  consume: (rows: T[]) => void,
  options: { optional?: boolean; selector?: string; fallback?: string } = {},
) {
  let token = "";
  do {
    const params = new URLSearchParams({ limit: "250" });
    if (options.selector) params.set("labelSelector", options.selector);
    if (token) params.set("continue", token);
    let res = await read(path + "?" + params);
    if (options.fallback && res.status === 404 && !token) {
      path = options.fallback;
      res = await read(path + "?" + params);
    }
    if (!res.ok)
      return res.status === 404 && !token && options.optional
        ? "absent"
        : res.status === 403 || res.status === 401
          ? "forbidden"
          : "unavailable";
    const body = (await res.json()) as {
      items: T[];
      metadata?: { continue?: string };
    };
    if (!Array.isArray(body.items)) return "unavailable";
    consume(body.items);
    token = body.metadata?.continue ?? "";
  } while (token);
  return "ok";
}

const gib = (value?: string) => (parseQuantity(value) ?? 0) / 2 ** 30;
const has = (conditions: Condition[] | undefined, name: string) =>
  conditions?.some((c) => c.type === name && c.status === "True");
function podState(status: Resource["status"]) {
  const phase = status?.phase;
  const ready = has(status?.conditions, "Ready");
  const waiting = [
    ...(status?.initContainerStatuses ?? []),
    ...(status?.containerStatuses ?? []),
  ]
    .map((x) => x.state?.waiting?.reason)
    .find((r) => r && r !== "ContainerCreating" && r !== "PodInitializing");
  return { phase, ready, waiting, issue: !!waiting || phase !== "Running" || !ready };
}

export function affectedReplicaSets(pods: Resource[]) {
  const owners = new Map<string, string | undefined>();
  for (const { metadata: m, status } of pods) {
    if (
      m.deletionTimestamp ||
      status?.phase === "Succeeded" ||
      status?.phase === "Failed"
    )
      continue;
    const owner = m.ownerReferences?.find((x) => x.controller);
    if (owner?.kind !== "ReplicaSet" || !podState(status).issue) continue;
    // Owner references come from workloads. Never allow URL path segments.
    if (!m.namespace || !/^[a-z0-9][a-z0-9.-]*$/.test(owner.name)) continue;
    const key = m.namespace + "/" + owner.name;
    owners.set(key, owner.uid);
  }
  return owners;
}

export type Resources = Partial<Record<Source | "ReplicaSets", Resource[]>>;

export function project(c: Cluster, resources: Resources) {
  const { counts, problems } = c;
  const namespaces = new Map<string, Namespace>();
  const ns = (name: string) => {
    let value = namespaces.get(name);
    if (!value) {
      value = {
        name,
        pods: 0,
        cpuReq: 0,
        ramReq: 0,
        claims: 0,
        blockGiB: 0,
        db: 0,
        buckets: 0,
      };
      namespaces.set(name, value);
    }
    return value;
  };
  const add = (key: string, by = 1) => {
    counts[key] = (counts[key] ?? 0) + by;
  };
  for (const r of resources.Namespaces ?? []) {
    ns(r.metadata.name).owner =
      r.metadata.annotations?.[KMC_ANN_OWNER]?.trim() || undefined;
  }
  for (const { metadata: m, status, spec } of resources.Nodes ?? []) {
    const labels = m.labels ?? {};
    const ready = !!has(status?.conditions, "Ready");
    c.nodes++;
    if (ready) c.ready++;
    const pressure =
      status?.conditions
        ?.filter((x) => x.status === "True" && x.type.endsWith("Pressure"))
        .map((x) => x.type) ?? [];
    if (!ready || pressure.length)
      problems.push({
        level: ready ? "warning" : "critical",
        title: ready ? "Node pressure" : "Node not ready",
        resource: m.name,
        evidence: pressure.join(", ") || "Ready condition is false or missing.",
        action: "Inspect node conditions and events before placing new workloads.",
        tab: "Compute",
      });
    if (
      "node-role.kubernetes.io/control-plane" in labels ||
      "node-role.kubernetes.io/master" in labels
    )
      continue;
    const a = status?.allocatable;
    c.workers.push({
      name: m.name,
      ready,
      cordoned: !!spec?.unschedulable,
      arch: labels["kubernetes.io/arch"] ?? "—",
      cpu: parseQuantity(a?.cpu) ?? 0,
      ram: gib(a?.memory),
      cpuReq: 0,
      ramReq: 0,
      bonds: [],
      kvm:
        labels["kubevirt.io/schedulable"] === "true" &&
        (parseQuantity(a?.["devices.kubevirt.io/kvm"]) ?? 0) > 0,
    });
  }
  const workers = new Map(c.workers.map((w) => [w.name, w]));
  const deficits = new Map<string, Problem>();
  const parents = new Map<string, { name: string; uid?: string }>();
  for (const { metadata: m } of resources.ReplicaSets ?? []) {
    const deployment = m.ownerReferences?.find(
      (o) => o.controller && o.kind === "Deployment",
    );
    if (deployment)
      parents.set(m.namespace + "/" + m.name, { name: deployment.name, uid: m.uid });
  }
  for (const kind of ["Deployments", "StatefulSets", "DaemonSets"] as const) {
    for (const { metadata: m, spec, status } of resources[kind] ?? []) {
      if (m.deletionTimestamp) continue;
      add(kind);
      const daemon = kind === "DaemonSets";
      const desired = daemon ? status?.desiredNumberScheduled : (spec?.replicas ?? 1);
      const ready = (daemon ? status?.numberReady : status?.readyReplicas) ?? 0;
      if (desired == null || desired <= ready) continue;
      add("deficits");
      const resource = m.namespace + "/" + m.name;
      const problem: Problem = {
        level: ready ? "warning" : "critical",
        title: kind.slice(0, -1) + " below target",
        resource,
        evidence: `${ready} of ${desired} replicas ready.`,
        action: "Check rollout events, scheduling and readiness probes.",
        tab: "Ownership",
      };
      deficits.set(kind.slice(0, -1) + "/" + resource, problem);
      problems.push(problem);
    }
  }
  const failures = new Map<string, { count: number; reason: string; resource: string }>();
  const requests = new Map<string, number>();
  for (const { metadata: m, spec, status } of resources.Pods ?? []) {
    const phase = status?.phase;
    if (phase === "Succeeded" || phase === "Failed") continue;
    const namespace = m.namespace!;
    const group = ns(namespace);
    const node = workers.get(spec?.nodeName ?? "");
    if (node) {
      for (const ctr of spec?.containers ?? []) {
        const req = ctr.resources?.requests;
        const cpu = parseQuantity(req?.cpu) ?? 0,
          ram = gib(req?.memory);
        node.cpuReq += cpu;
        const key = node.name + "/" + namespace;
        const cores = (requests.get(key) ?? 0) + cpu;
        requests.set(key, cores);
        if (cores > (node.largestRequest?.cores ?? 0))
          node.largestRequest = { namespace, cores };
        node.ramReq += ram;
        group.cpuReq += cpu;
        group.ramReq += ram;
      }
    }
    if (m.deletionTimestamp) continue;
    const { ready, waiting, issue: affected } = podState(status);
    if (phase === "Running") {
      group.pods++;
      add("running");
      if (ready) add("readyPods");
    }
    if (phase === "Pending") add("pending");
    if (waiting) add("waiting");
    if (!affected) continue;
    const owner = m.ownerReferences?.find((x) => x.controller);
    const parent =
      owner?.kind === "ReplicaSet"
        ? parents.get(namespace + "/" + owner.name)
        : undefined;
    const deployment =
      !owner?.uid || owner.uid === parent?.uid ? parent?.name : undefined;
    const resource = namespace + "/" + (deployment ?? owner?.name ?? m.name);
    const key = (deployment ? "Deployment" : (owner?.kind ?? "Pod")) + "/" + resource;
    const reason =
      waiting ?? (phase === "Running" ? "Readiness check pending" : (phase ?? "Unknown"));
    const issue = failures.get(key) ?? { count: 0, reason, resource };
    issue.count++;
    failures.set(key, issue);
  }
  for (const [key, { count, reason, resource }] of failures) {
    const deficit = deficits.get(key);
    if (deficit) {
      deficit.evidence += " " + count + " pod(s) · " + reason + ".";
      continue;
    }
    problems.push({
      level: "warning",
      title: reason,
      resource,
      evidence: `${count} pod(s) affected.`,
      action: /ImagePull/.test(reason)
        ? "Check the image reference and pull events."
        : "Review pod events, placement and container readiness.",
      tab: "Ownership",
    });
  }
  const constrained = c.workers.filter((n) => n.cpu > 0 && n.cpuReq / n.cpu >= 0.9);
  if (constrained.length)
    problems.push({
      level: "warning",
      title: "High CPU requests",
      resource: constrained.map((n) => n.name).join(", "),
      evidence: "At least 90% of allocatable CPU is requested on these workers.",
      action: "Check remaining placement options before launching new workloads.",
      tab: "Compute",
    });
  for (const { metadata: m, spec, status } of resources.VMs ?? []) {
    const namespace = m.namespace!;
    ns(namespace);
    const state = status?.printableStatus ?? "Unknown";
    const off = spec?.runStrategy === "Halted" || spec?.running === false;
    const vm = {
      name: m.name,
      namespace,
      owner: m.annotations?.[KMC_ANN_OWNER]?.trim() || undefined,
      status: state,
      off,
    };
    c.vms.push(vm);
    add("vms");
    if (vm.owner) add("ownedVMs");
    if (state === "Running") add("on");
    if (off && state === "Stopped") add("off");
    const expected =
      spec?.running === true ||
      spec?.runStrategy === "Always" ||
      spec?.runStrategy === "RerunOnFailure";
    if (
      !off &&
      ((expected && (state === "Stopped" || state === "Unknown")) ||
        (state === "Running" && status?.ready === false) ||
        /Error|Failed|Unschedulable|CrashLoop|BackOff|NotFound|Unresponsive|PendingAllocation/.test(
          state,
        ))
    ) {
      add("vmFailures");
      problems.push({
        level: "warning",
        title: "VM needs attention",
        resource: namespace + "/" + m.name,
        evidence: state + " · " + (spec?.runStrategy ?? "running requested"),
        action: "Check the VM conditions and events.",
        tab: "Compute",
        href: vmPath(c.id, vm),
      });
    }
  }
  for (const { metadata: m, spec, status } of resources.PVCs ?? []) {
    const namespace = m.namespace!,
      storage = spec?.storageClassName || "Unclassified";
    const requested = gib(spec?.resources?.requests?.storage);
    c.claims.push({ name: m.name, namespace, storage, requested });
    const group = ns(namespace);
    group.claims++;
    if (storage.startsWith("ceph-block")) group.blockGiB += requested;
    add("claims");
    if (status?.phase === "Bound") add("bound");
    else
      problems.push({
        level: "review",
        title: "Unbound claim",
        resource: namespace + "/" + m.name,
        evidence: status?.phase ?? "Unknown",
        action: "Check the storage class and whether a first consumer is required.",
        tab: "Storage",
      });
  }
  for (const { metadata: m, spec, status } of resources.Databases ?? []) {
    const desired = spec?.instances ?? 1,
      ready = status?.readyInstances ?? 0;
    ns(m.namespace!).db++;
    add("db");
    add("instances", ready);
    if (
      desired === ready &&
      (has(status?.conditions, "Ready") || status?.phase === "Cluster in healthy state")
    )
      add("healthyDb");
    else
      problems.push({
        level: ready ? "warning" : "critical",
        title: "Database not ready",
        resource: m.namespace + "/" + m.name,
        evidence: `${ready}/${desired} instances · ${status?.phase ?? "Unknown"}`,
        action: "Inspect database conditions, storage and replica status.",
        tab: "Health",
        href: `/databases/${c.id}/${m.namespace}/${m.name}`,
      });
  }
  // Reuse the existing Deployment scan on clusters with legacy Helm caches.
  // A Valkey CR wins if a migration temporarily has both resources.
  const caches = new Map<string, Resource>();
  for (const r of [...(resources.Deployments ?? []), ...(resources.Caches ?? [])]) {
    if (r.cacheState && r.metadata.namespace)
      caches.set(r.metadata.namespace + "/" + r.metadata.name, r);
  }
  for (const [resource, { metadata: m, cacheState }] of caches) {
    add("caches");
    if (cacheState === "Ready") add("readyCaches");
    else if (cacheState === "Degraded" || cacheState === "Progressing")
      problems.push({
        level: "warning",
        title: "Cache not ready",
        resource,
        evidence: cacheState,
        action: "Inspect the cache conditions and events.",
        tab: "Health",
        href: cachePath({ cluster: c.id, namespace: m.namespace!, name: m.name }),
      });
  }
  for (const { metadata: m, status } of resources.Routers ?? []) {
    add("routers");
    if (status?.phase === "Ready") {
      add("readyRouters");
      continue;
    }
    const vm = c.vms.find(
      (v) => v.namespace === m.namespace && v.name === (status?.vmName ?? m.name),
    );
    const halted = vm?.off && vm.status === "Stopped";
    problems.push({
      level: halted ? "review" : "warning",
      title: "Router " + (status?.phase ?? "unknown"),
      resource: m.namespace + "/" + m.name,
      evidence: halted
        ? "Appliance VM is halted by policy."
        : "Router has not reported Ready.",
      action: halted
        ? "Confirm the desired appliance state."
        : "Review router conditions and appliance events.",
      tab: "Network",
      href: `/routers/${c.id}/${m.namespace}/${m.name}`,
    });
  }
  for (const row of resources.Guests ?? []) {
    add("guests");
    if (row.spec?.paused || has(row.status?.conditions, "Paused")) add("paused");
  }
  for (const row of resources.Volumes ?? []) {
    add("volumes");
    if (row.status?.phase === "Succeeded") add("imported");
  }
  for (const row of resources.Buckets ?? []) {
    ns(row.metadata.namespace!).buckets++;
    add("buckets");
    if (row.status?.phase === "Bound") add("boundBuckets");
  }
  for (const r of resources.Services ?? [])
    if (r.spec?.type === "LoadBalancer") {
      add("lb");
      if (r.status?.loadBalancer?.ingress?.length) add("assigned");
    }
  for (const r of resources.HTTPRoutes ?? []) {
    add("routes");
    if (r.status?.parents?.some((p) => has(p.conditions, "Accepted"))) add("accepted");
  }
  for (const r of resources.VLANs ?? []) {
    add("allocated", r.status?.allocated ?? 0);
    add("available", r.status?.available ?? 0);
  }
  for (const k of [
    "VPCs",
    "Transit",
    "Attachments",
    "Addresses",
    "Floating",
    "Forwards",
  ] as const) {
    for (const r of resources[k] ?? []) {
      add(k);
      if (r.status?.phase === (k === "Addresses" ? "Bound" : "Ready")) add("ready" + k);
    }
  }
  c.namespaces = [...namespaces.values()];
}
