/**
 * Live guest-cluster inventory (nodes + workloads) via the CAPI kubeconfig Secret.
 *
 * The Secret is read with the impersonated host-cluster client (same access
 * gate as `kubectl get secret`). The kubeconfig is cluster-admin on the guest
 * and is never sent to the browser. Impersonate headers are not applied.
 */
import * as k8s from "@kubernetes/client-node";
import { formatError } from "~/lib/errors";
import type {
  ClusterId,
  WorkloadClusterConnectError,
  WorkloadClusterNode,
  WorkloadClusterNodesResult,
  WorkloadClusterWorkload,
  WorkloadClusterWorkloadsResult,
  WorkloadKind,
  WorkloadPodPhaseCounts,
  WorkloadProblemPod,
} from "~/lib/types";
import {
  CAPI_CLUSTER_PLURAL,
  CAPI_GROUP,
  CAPI_KUBECONFIG_SECRET_KEYS,
  CAPI_VERSION,
  CAPI_VERSION_FALLBACK,
  CAPK_CLUSTER_PLURAL,
  CAPK_GROUP,
  CAPK_VERSION,
} from "~/lib/k8s/constants";
import {
  clientsFromKubeConfig,
  getClusterClients,
  k8sFetch,
  type WorkloadClusterClients,
} from "~/lib/k8s/clients.server";
import { isForbiddenError, isNotFoundError } from "~/lib/k8s/networking-cr.server";
import { formatQuotaQuantity } from "~/namespaces/quantity";

const PROBE_TIMEOUT_MS = 5000;
const LIST_TIMEOUT_MS = 8000;
const PROBLEM_POD_LIMIT = 50;
const DEFAULT_APISERVER_PORT = 6443;
const HOSTNAME_ANN = "external-dns.alpha.kubernetes.io/hostname";

type ConnectOk = {
  ok: true;
  clients: WorkloadClusterClients;
  version: string;
  server: string;
};

type ConnectResult = ConnectOk | { ok: false; error: WorkloadClusterConnectError };

type Condition = {
  type?: string;
  status?: string;
  reason?: string;
  message?: string;
};

type Address = { type?: string; address?: string };

type ReplicaStatus = {
  replicas?: number;
  readyReplicas?: number;
  availableReplicas?: number;
  updatedReplicas?: number;
};

type KubeNode = {
  metadata?: {
    name?: string;
    creationTimestamp?: string | Date;
    labels?: Record<string, string>;
  };
  spec?: { unschedulable?: boolean };
  status?: {
    conditions?: Condition[];
    addresses?: Address[];
    capacity?: Record<string, string>;
    allocatable?: Record<string, string>;
    nodeInfo?: { kubeletVersion?: string; osImage?: string };
  };
};

type KubeController = {
  kind?: string;
  metadata?: {
    name?: string;
    namespace?: string;
    creationTimestamp?: string | Date;
  };
  spec?: {
    replicas?: number;
    schedule?: string;
    suspend?: boolean;
    completions?: number;
  };
  status?: ReplicaStatus & {
    numberReady?: number;
    desiredNumberScheduled?: number;
    currentNumberScheduled?: number;
    numberAvailable?: number;
    succeeded?: number;
    failed?: number;
    active?: number | Array<{ name?: string }>;
    conditions?: Condition[];
  };
};

type KubePod = {
  metadata?: {
    name?: string;
    namespace?: string;
    creationTimestamp?: string | Date;
  };
  spec?: { nodeName?: string };
  status?: {
    phase?: string;
    reason?: string;
    message?: string;
    containerStatuses?: Array<{
      ready?: boolean;
      restartCount?: number;
      state?: {
        waiting?: { reason?: string; message?: string };
        terminated?: { reason?: string; message?: string };
      };
    }>;
    initContainerStatuses?: Array<{
      state?: {
        waiting?: { reason?: string; message?: string };
      };
    }>;
  };
};

function looksLikeKubeconfig(text: string): boolean {
  return text.includes("clusters:") || /\bapiVersion:\s*v1\b/.test(text);
}

function decodeSecretValue(value: unknown): string | undefined {
  if (value == null) return undefined;
  if (Buffer.isBuffer(value)) {
    const text = value.toString("utf8");
    return text || undefined;
  }
  if (typeof value !== "string" || !value) return undefined;
  if (looksLikeKubeconfig(value)) return value;
  try {
    const decoded = Buffer.from(value, "base64").toString("utf8");
    if (looksLikeKubeconfig(decoded)) return decoded;
  } catch {
    // fall through
  }
  return value;
}

function kubeconfigFromSecretData(
  data: Record<string, unknown> | undefined,
): string | undefined {
  if (!data) return undefined;
  for (const key of CAPI_KUBECONFIG_SECRET_KEYS) {
    const yaml = decodeSecretValue(data[key]);
    if (yaml?.trim()) return yaml;
  }
  return undefined;
}

function toIsoTimestamp(value: string | Date | undefined): string {
  if (value == null) return "";
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "" : value.toISOString();
  }
  if (typeof value === "string") return value;
  return "";
}

function normalizeServer(server: string): string {
  return server.trim().replace(/\/+$/, "");
}

function httpsServer(host: string, port?: number): string {
  const trimmed = host.trim().replace(/\.$/, "");
  if (/^https?:\/\//i.test(trimmed)) return normalizeServer(trimmed);
  const needsBrackets = trimmed.includes(":") && !trimmed.startsWith("[");
  const hostPart = needsBrackets ? `[${trimmed}]` : trimmed;
  if (/:\d+$/.test(hostPart) || /^\[[^\]]+\]:\d+$/.test(hostPart)) {
    return `https://${hostPart}`;
  }
  return `https://${hostPart}:${port ?? DEFAULT_APISERVER_PORT}`;
}

function uniqueServers(servers: Array<string | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of servers) {
    if (!raw?.trim()) continue;
    const server = normalizeServer(raw);
    const key = server.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(server);
  }
  return out;
}

function kubeConfigFromYaml(yaml: string, server?: string): k8s.KubeConfig {
  const kc = new k8s.KubeConfig();
  kc.loadFromString(yaml);
  if (!kc.getCurrentContext()) {
    const first = kc.getContexts()[0];
    if (first?.name) kc.setCurrentContext(first.name);
  }
  if (server) {
    const current = kc.getCurrentCluster();
    if (current) {
      const rewritten: k8s.Cluster = { ...current, server };
      const idx = kc.clusters.findIndex((c) => c.name === current.name);
      if (idx >= 0) kc.clusters[idx] = rewritten;
      else kc.addCluster(rewritten);
    }
  }
  return kc;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function connectError(
  kind: WorkloadClusterConnectError["kind"],
  message: string,
): WorkloadClusterConnectError {
  return { kind, message };
}

async function readKubeconfigSecret(
  cluster: ClusterId,
  namespace: string,
  name: string,
): Promise<{ yaml: string } | { error: WorkloadClusterConnectError }> {
  const { core } = getClusterClients(cluster);
  const secretNames = [`${name}-kubeconfig`, `${name}-kubeconfig-admin`];
  let lastNotFound = false;

  for (const secretName of secretNames) {
    try {
      const secret = await core.readNamespacedSecret({ name: secretName, namespace });
      const yaml = kubeconfigFromSecretData(
        secret.data as Record<string, unknown> | undefined,
      );
      if (!yaml?.trim()) {
        return {
          error: connectError(
            "invalid",
            `Secret ${namespace}/${secretName} has no kubeconfig in keys ${CAPI_KUBECONFIG_SECRET_KEYS.join(", ")}.`,
          ),
        };
      }
      return { yaml };
    } catch (err) {
      if (isForbiddenError(err)) {
        return {
          error: connectError(
            "forbidden",
            `Cannot read kubeconfig Secret ${namespace}/${secretName}. Need get access on that Secret.`,
          ),
        };
      }
      if (isNotFoundError(err)) {
        lastNotFound = true;
        continue;
      }
      return {
        error: connectError(
          "unreachable",
          `Failed to read kubeconfig Secret ${namespace}/${secretName}: ${formatError(err)}`,
        ),
      };
    }
  }

  if (lastNotFound) {
    return {
      error: connectError(
        "not-found",
        `Kubeconfig Secret ${namespace}/${name}-kubeconfig not found. The control plane may still be initializing.`,
      ),
    };
  }
  return {
    error: connectError("not-found", `No kubeconfig Secret found for cluster ${name}.`),
  };
}

async function probeVersion(kc: k8s.KubeConfig): Promise<string> {
  const res = await withTimeout(
    k8sFetch(kc, "/version", {}, PROBE_TIMEOUT_MS),
    PROBE_TIMEOUT_MS,
    "Guest apiserver /version",
  );
  const body = await res.text();
  if (!res.ok) {
    throw new Error(`GET /version returned ${res.status}: ${body.slice(0, 200)}`);
  }
  let parsed: { gitVersion?: string; major?: string; minor?: string };
  try {
    parsed = JSON.parse(body) as typeof parsed;
  } catch {
    throw new Error("Guest apiserver /version was not JSON");
  }
  const version = parsed.gitVersion?.trim();
  if (version) return version;
  if (parsed.major && parsed.minor) return `v${parsed.major}.${parsed.minor}`;
  throw new Error("Guest apiserver /version had no gitVersion");
}

async function tryConnect(yaml: string, server: string): Promise<ConnectResult> {
  try {
    const kc = kubeConfigFromYaml(yaml, server);
    const version = await probeVersion(kc);
    return { ok: true, clients: clientsFromKubeConfig(kc), version, server };
  } catch (err) {
    return {
      ok: false,
      error: connectError(
        "unreachable",
        `Workload API unreachable at ${server}: ${formatError(err)}`,
      ),
    };
  }
}

async function listFallbackServers(
  cluster: ClusterId,
  namespace: string,
  name: string,
): Promise<string[]> {
  const { custom, core } = getClusterClients(cluster);
  const servers: string[] = [];
  let infraName: string | undefined;

  for (const version of [CAPI_VERSION, CAPI_VERSION_FALLBACK]) {
    try {
      const obj = (await custom.getNamespacedCustomObject({
        group: CAPI_GROUP,
        version,
        namespace,
        plural: CAPI_CLUSTER_PLURAL,
        name,
      })) as {
        spec?: {
          controlPlaneEndpoint?: { host?: string; port?: number };
          infrastructureRef?: { name?: string };
        };
      };
      const ep = obj.spec?.controlPlaneEndpoint;
      if (ep?.host?.trim()) {
        servers.push(httpsServer(ep.host, ep.port ?? DEFAULT_APISERVER_PORT));
      }
      infraName = obj.spec?.infrastructureRef?.name?.trim() || undefined;
      break;
    } catch (err) {
      if (isNotFoundError(err)) continue;
      break;
    }
  }

  try {
    const kv = (await custom.getNamespacedCustomObject({
      group: CAPK_GROUP,
      version: CAPK_VERSION,
      namespace,
      plural: CAPK_CLUSTER_PLURAL,
      name: infraName || name,
    })) as {
      spec?: {
        controlPlaneServiceTemplate?: {
          metadata?: { annotations?: Record<string, string> };
        };
      };
    };
    const hostname =
      kv.spec?.controlPlaneServiceTemplate?.metadata?.annotations?.[HOSTNAME_ANN];
    if (hostname?.trim()) {
      servers.push(httpsServer(hostname, DEFAULT_APISERVER_PORT));
    }
  } catch {
    // optional
  }

  try {
    const lb = await core.readNamespacedService({
      name: `${name}-lb`,
      namespace,
    });
    const ingress = lb.status?.loadBalancer?.ingress?.[0];
    const host = ingress?.hostname?.trim() || ingress?.ip?.trim() || lb.spec?.clusterIP;
    if (host) servers.push(httpsServer(host, DEFAULT_APISERVER_PORT));
  } catch {
    // optional
  }

  return uniqueServers(servers);
}

async function connectWorkloadCluster(
  cluster: ClusterId,
  namespace: string,
  name: string,
): Promise<ConnectResult> {
  const secret = await readKubeconfigSecret(cluster, namespace, name);
  if ("error" in secret) return { ok: false, error: secret.error };

  const original = kubeConfigFromYaml(secret.yaml);
  const kubeconfigServer = original.getCurrentCluster()?.server;
  const tried: string[] = [];
  let last: ConnectResult | undefined;

  const firstPass = uniqueServers([kubeconfigServer]);
  for (const server of firstPass) {
    tried.push(server);
    last = await tryConnect(secret.yaml, server);
    if (last.ok) return last;
  }

  const fallbacks = await listFallbackServers(cluster, namespace, name);
  for (const server of fallbacks) {
    if (tried.some((s) => s.toLowerCase() === server.toLowerCase())) continue;
    last = await tryConnect(secret.yaml, server);
    if (last.ok) return last;
  }

  return (
    last ?? {
      ok: false,
      error: connectError("invalid", "Workload kubeconfig has no apiserver URL."),
    }
  );
}

function emptyPodCounts(): WorkloadPodPhaseCounts {
  return { running: 0, pending: 0, succeeded: 0, failed: 0, unknown: 0, total: 0 };
}

function failedResult(
  error: WorkloadClusterConnectError,
): WorkloadClusterNodesResult & WorkloadClusterWorkloadsResult {
  return { error, nodes: [], workloads: [], pods: emptyPodCounts(), problemPods: [] };
}

function nodeRoles(labels?: Record<string, string>): string[] {
  if (!labels) return [];
  const roles = new Set<string>();
  for (const key of Object.keys(labels)) {
    const prefix = "node-role.kubernetes.io/";
    if (key.startsWith(prefix)) {
      const role = key.slice(prefix.length).trim();
      if (role) roles.add(role);
    }
  }
  const classic = labels["kubernetes.io/role"]?.trim();
  if (classic) roles.add(classic);
  if (roles.has("master") && !roles.has("control-plane")) {
    roles.add("control-plane");
  }
  return [...roles].sort((a, b) => {
    if (a === "control-plane") return -1;
    if (b === "control-plane") return 1;
    return a.localeCompare(b);
  });
}

function conditionOf(
  conditions: Condition[] | undefined,
  type: string,
): Condition | undefined {
  return conditions?.find((c) => c.type === type);
}

function formatResourcePair(
  allocatable: string | undefined,
  capacity: string | undefined,
  unitKind: "cpu" | "memory",
): string | undefined {
  if (!allocatable && !capacity) return undefined;
  return `${formatQuotaQuantity(allocatable, unitKind)} / ${formatQuotaQuantity(capacity, unitKind)}`;
}

function mapNode(node: KubeNode): WorkloadClusterNode {
  const ready = conditionOf(node.status?.conditions, "Ready")?.status === "True";
  const unschedulable = node.spec?.unschedulable === true;
  let status = ready ? "Ready" : "NotReady";
  if (unschedulable) status = "SchedulingDisabled";
  const readyCond = conditionOf(node.status?.conditions, "Ready");
  const internal = node.status?.addresses?.find(
    (a) => a.type === "InternalIP" && a.address?.trim(),
  );

  return {
    name: node.metadata?.name ?? "unknown",
    ready,
    unschedulable,
    status,
    roles: nodeRoles(node.metadata?.labels),
    kubeletVersion: node.status?.nodeInfo?.kubeletVersion?.trim() || undefined,
    osImage: node.status?.nodeInfo?.osImage?.trim() || undefined,
    internalIp: internal?.address?.trim() || undefined,
    cpu: formatResourcePair(
      node.status?.allocatable?.cpu,
      node.status?.capacity?.cpu,
      "cpu",
    ),
    memory: formatResourcePair(
      node.status?.allocatable?.memory,
      node.status?.capacity?.memory,
      "memory",
    ),
    podsAllocatable: node.status?.allocatable?.pods,
    age: toIsoTimestamp(node.metadata?.creationTimestamp),
    message: ready ? undefined : readyCond?.message?.trim() || readyCond?.reason,
  };
}

function controllerReady(
  kind: WorkloadKind,
  spec: KubeController["spec"],
  status: KubeController["status"],
): { ready: boolean; status: string; readyReplicas: number; desiredReplicas: number } {
  if (kind === "DaemonSet") {
    const desired = status?.desiredNumberScheduled ?? 0;
    const readyN = status?.numberReady ?? 0;
    return {
      ready: desired === 0 || readyN >= desired,
      status: desired === 0 || readyN >= desired ? "Ready" : "NotReady",
      readyReplicas: readyN,
      desiredReplicas: desired,
    };
  }
  if (kind === "Job") {
    const desired = spec?.completions ?? 1;
    const succeeded = status?.succeeded ?? 0;
    const failed = status?.failed ?? 0;
    const active = typeof status?.active === "number" ? status.active : 0;
    if (succeeded >= desired) {
      return {
        ready: true,
        status: "Complete",
        readyReplicas: succeeded,
        desiredReplicas: desired,
      };
    }
    if (failed > 0 && active === 0 && succeeded < desired) {
      return {
        ready: false,
        status: "Failed",
        readyReplicas: succeeded,
        desiredReplicas: desired,
      };
    }
    return {
      ready: false,
      status: "Active",
      readyReplicas: succeeded,
      desiredReplicas: desired,
    };
  }
  if (kind === "CronJob") {
    const activeList = Array.isArray(status?.active) ? status.active.length : 0;
    if (spec?.suspend) {
      return {
        ready: true,
        status: "Suspended",
        readyReplicas: activeList,
        desiredReplicas: 0,
      };
    }
    return {
      ready: true,
      status: activeList > 0 ? "Active" : "Ready",
      readyReplicas: activeList,
      desiredReplicas: 0,
    };
  }
  const desired = spec?.replicas ?? 0;
  const readyN = status?.readyReplicas ?? 0;
  const available = status?.availableReplicas ?? readyN;
  const isReady = desired === 0 || (readyN >= desired && available >= desired);
  return {
    ready: isReady,
    status: isReady ? "Ready" : "NotReady",
    readyReplicas: readyN,
    desiredReplicas: desired,
  };
}

function mapWorkload(kind: WorkloadKind, obj: KubeController): WorkloadClusterWorkload {
  const mapped = controllerReady(kind, obj.spec, obj.status);
  const available = conditionOf(obj.status?.conditions, "Available");
  const progressing = conditionOf(obj.status?.conditions, "Progressing");
  let message: string | undefined;
  if (!mapped.ready) {
    message =
      available?.message?.trim() ||
      progressing?.message?.trim() ||
      available?.reason ||
      progressing?.reason;
  }
  return {
    kind,
    namespace: obj.metadata?.namespace ?? "default",
    name: obj.metadata?.name ?? "unknown",
    ready: mapped.ready,
    status: mapped.status,
    readyReplicas: mapped.readyReplicas,
    desiredReplicas: mapped.desiredReplicas,
    schedule: kind === "CronJob" ? obj.spec?.schedule?.trim() || undefined : undefined,
    age: toIsoTimestamp(obj.metadata?.creationTimestamp),
    message,
  };
}

function waitingProblem(waiting?: {
  reason?: string;
  message?: string;
}): { reason: string; message?: string } | undefined {
  const reason = waiting?.reason?.trim();
  if (!reason) return undefined;
  if (reason === "ContainerCreating" || reason === "PodInitializing") return undefined;
  return { reason, message: waiting?.message?.trim() };
}

function podProblem(pod: KubePod): { reason?: string; message?: string } | null {
  const phase = pod.status?.phase ?? "Unknown";
  if (phase === "Succeeded") return null;

  for (const cs of pod.status?.initContainerStatuses ?? []) {
    const problem = waitingProblem(cs.state?.waiting);
    if (problem) return problem;
  }
  for (const cs of pod.status?.containerStatuses ?? []) {
    const problem = waitingProblem(cs.state?.waiting);
    if (problem) return problem;
  }

  if (phase === "Running") return null;
  return {
    reason: pod.status?.reason?.trim() || phase,
    message: pod.status?.message?.trim(),
  };
}

function mapProblemPod(pod: KubePod): WorkloadProblemPod | undefined {
  const problem = podProblem(pod);
  if (!problem) return undefined;
  return {
    namespace: pod.metadata?.namespace ?? "default",
    name: pod.metadata?.name ?? "unknown",
    phase: pod.status?.phase ?? "Unknown",
    nodeName: pod.spec?.nodeName,
    reason: problem.reason,
    message: problem.message,
    age: toIsoTimestamp(pod.metadata?.creationTimestamp),
  };
}

function countPodPhase(phase: string | undefined, counts: WorkloadPodPhaseCounts): void {
  counts.total += 1;
  switch (phase) {
    case "Running":
      counts.running += 1;
      break;
    case "Pending":
      counts.pending += 1;
      break;
    case "Succeeded":
      counts.succeeded += 1;
      break;
    case "Failed":
      counts.failed += 1;
      break;
    default:
      counts.unknown += 1;
  }
}

function sortWorkloads(items: WorkloadClusterWorkload[]): WorkloadClusterWorkload[] {
  return items.sort((a, b) => {
    if (a.ready !== b.ready) return a.ready ? 1 : -1;
    const ns = a.namespace.localeCompare(b.namespace);
    if (ns) return ns;
    if (a.kind !== b.kind) return a.kind.localeCompare(b.kind);
    return a.name.localeCompare(b.name);
  });
}

function sortNodes(items: WorkloadClusterNode[]): WorkloadClusterNode[] {
  return items.sort((a, b) => {
    const aCp = a.roles.includes("control-plane") || a.roles.includes("master");
    const bCp = b.roles.includes("control-plane") || b.roles.includes("master");
    if (aCp !== bCp) return aCp ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export async function listWorkloadNodes(
  cluster: ClusterId,
  namespace: string,
  name: string,
): Promise<WorkloadClusterNodesResult> {
  const conn = await connectWorkloadCluster(cluster, namespace, name);
  if (!conn.ok) return failedResult(conn.error);

  try {
    const res = await withTimeout(
      conn.clients.core.listNode({ timeoutSeconds: 8 }),
      LIST_TIMEOUT_MS,
      "list nodes",
    );
    const nodes = sortNodes((res.items ?? []).map((n) => mapNode(n as KubeNode)));
    return { server: conn.server, version: conn.version, nodes };
  } catch (err) {
    return failedResult(
      connectError("unreachable", `Failed to list nodes: ${formatError(err)}`),
    );
  }
}

export async function listWorkloadWorkloads(
  cluster: ClusterId,
  namespace: string,
  name: string,
): Promise<WorkloadClusterWorkloadsResult> {
  const conn = await connectWorkloadCluster(cluster, namespace, name);
  if (!conn.ok) return failedResult(conn.error);

  const { apps, batch, core } = conn.clients;
  const listOpts = { timeoutSeconds: 8 };

  try {
    const [deployments, statefulsets, daemonsets, jobs, cronjobs, pods] =
      await withTimeout(
        Promise.all([
          apps.listDeploymentForAllNamespaces(listOpts).catch(() => ({ items: [] })),
          apps.listStatefulSetForAllNamespaces(listOpts).catch(() => ({ items: [] })),
          apps.listDaemonSetForAllNamespaces(listOpts).catch(() => ({ items: [] })),
          batch.listJobForAllNamespaces(listOpts).catch(() => ({ items: [] })),
          batch.listCronJobForAllNamespaces(listOpts).catch(() => ({ items: [] })),
          core.listPodForAllNamespaces(listOpts).catch(() => ({ items: [] })),
        ]),
        LIST_TIMEOUT_MS,
        "list workloads",
      );

    const workloads = sortWorkloads([
      ...(deployments.items ?? []).map((o) =>
        mapWorkload("Deployment", o as KubeController),
      ),
      ...(statefulsets.items ?? []).map((o) =>
        mapWorkload("StatefulSet", o as KubeController),
      ),
      ...(daemonsets.items ?? []).map((o) =>
        mapWorkload("DaemonSet", o as KubeController),
      ),
      ...(jobs.items ?? []).map((o) => mapWorkload("Job", o as KubeController)),
      ...(cronjobs.items ?? []).map((o) => mapWorkload("CronJob", o as KubeController)),
    ]);

    const podCounts = emptyPodCounts();
    const problemPods: WorkloadProblemPod[] = [];
    for (const pod of (pods.items ?? []) as KubePod[]) {
      countPodPhase(pod.status?.phase, podCounts);
      if (problemPods.length >= PROBLEM_POD_LIMIT) continue;
      const mapped = mapProblemPod(pod);
      if (mapped) problemPods.push(mapped);
    }
    problemPods.sort((a, b) => {
      const ns = a.namespace.localeCompare(b.namespace);
      if (ns) return ns;
      return a.name.localeCompare(b.name);
    });

    return {
      server: conn.server,
      version: conn.version,
      workloads,
      pods: podCounts,
      problemPods,
    };
  } catch (err) {
    return failedResult(
      connectError("unreachable", `Failed to list workloads: ${formatError(err)}`),
    );
  }
}
