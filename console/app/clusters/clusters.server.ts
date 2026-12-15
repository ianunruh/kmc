import { formatError } from "~/lib/errors";
import type {
  ClusterId,
  KubeClusterControlPlane,
  KubeClusterDetail,
  KubeClusterInfrastructure,
  KubeClusterMachine,
  KubeClusterMachineDeployment,
  KubeClusterNetwork,
  KubeClusterReplicaCounts,
  KubeClusterStatus,
  KubeClusterSummary,
  VmCondition,
} from "~/lib/types";
import {
  CAPI_CLUSTER_PLURAL,
  CAPI_CONTROLPLANE_GROUP,
  CAPI_GROUP,
  CAPI_KUBEADM_CONTROL_PLANE_KIND,
  CAPI_KUBEADM_CONTROL_PLANE_PLURAL,
  CAPI_LABEL_CLUSTER_NAME,
  CAPI_LABEL_CONTROL_PLANE,
  CAPI_LABEL_MACHINE_DEPLOYMENT,
  CAPI_MACHINE_DEPLOYMENT_PLURAL,
  CAPI_MACHINE_PLURAL,
  CAPI_VERSION,
  CAPI_VERSION_FALLBACK,
  CAPK_CLUSTER_KIND,
  CAPK_CLUSTER_PLURAL,
  CAPK_GROUP,
  CAPK_MACHINE_KIND,
  CAPK_MACHINE_PLURAL,
  CAPK_VERSION,
} from "~/lib/k8s/constants";
import { getClusterClients, getConfiguredContexts } from "~/lib/k8s/clients.server";
import { isForbiddenError, isNotFoundError } from "~/lib/k8s/networking-cr.server";
import { getCustomObjectYaml } from "~/lib/k8s/yaml.server";
import { listClusters } from "~/lib/k8s/cluster-health.server";

type ObjectRef = {
  apiVersion?: string;
  apiGroup?: string;
  kind?: string;
  name?: string;
  namespace?: string;
};

type Condition = {
  type?: string;
  status?: string;
  reason?: string;
  message?: string;
  lastTransitionTime?: string;
  severity?: string;
};

type ReplicaStatus = {
  desiredReplicas?: number;
  replicas?: number;
  readyReplicas?: number;
  availableReplicas?: number;
  upToDateReplicas?: number;
};

type Address = {
  address?: string;
  type?: string;
};

type CapiCluster = {
  metadata?: {
    name?: string;
    namespace?: string;
    uid?: string;
    creationTimestamp?: string;
    labels?: Record<string, string>;
    annotations?: Record<string, string>;
  };
  spec?: {
    paused?: boolean;
    clusterNetwork?: {
      pods?: { cidrBlocks?: string[] };
      services?: { cidrBlocks?: string[] };
      serviceDomain?: string;
    };
    controlPlaneEndpoint?: { host?: string; port?: number };
    controlPlaneRef?: ObjectRef;
    infrastructureRef?: ObjectRef;
    topology?: { class?: string; version?: string };
  };
  status?: {
    phase?: string;
    infrastructureReady?: boolean;
    controlPlaneReady?: boolean;
    failureMessage?: string;
    conditions?: Condition[];
    initialization?: {
      infrastructureProvisioned?: boolean;
      controlPlaneInitialized?: boolean;
    };
    controlPlane?: ReplicaStatus;
    workers?: ReplicaStatus;
    v1beta2?: {
      conditions?: Condition[];
      controlPlane?: ReplicaStatus;
      workers?: ReplicaStatus;
    };
  };
};

type CapiMachine = {
  metadata?: {
    name?: string;
    namespace?: string;
    creationTimestamp?: string;
    labels?: Record<string, string>;
  };
  spec?: {
    clusterName?: string;
    version?: string;
    infrastructureRef?: ObjectRef;
    providerID?: string;
  };
  status?: {
    phase?: string;
    nodeRef?: { name?: string };
    addresses?: Address[];
    conditions?: Condition[];
  };
};

type CapiMachineDeployment = {
  metadata?: {
    name?: string;
    namespace?: string;
    creationTimestamp?: string;
    labels?: Record<string, string>;
  };
  spec?: {
    clusterName?: string;
    replicas?: number;
    template?: { spec?: { version?: string } };
  };
  status?: {
    phase?: string;
    replicas?: number;
    readyReplicas?: number;
    availableReplicas?: number;
    upToDateReplicas?: number;
    conditions?: Condition[];
  };
};

type KubeadmControlPlane = {
  metadata?: {
    name?: string;
    namespace?: string;
    labels?: Record<string, string>;
  };
  spec?: { replicas?: number; version?: string };
  status?: {
    initialized?: boolean;
    version?: string;
    replicas?: number;
    readyReplicas?: number;
    availableReplicas?: number;
    upToDateReplicas?: number;
    conditions?: Condition[];
  };
};

type KubevirtCluster = {
  metadata?: { name?: string; namespace?: string };
  spec?: {
    controlPlaneEndpoint?: { host?: string; port?: number };
    controlPlaneServiceTemplate?: {
      metadata?: { annotations?: Record<string, string> };
      spec?: { type?: string };
    };
  };
  status?: { ready?: boolean; conditions?: Condition[] };
};

type KubevirtMachine = {
  metadata?: {
    name?: string;
    namespace?: string;
    labels?: Record<string, string>;
  };
  spec?: {
    providerID?: string;
    virtualMachineTemplate?: {
      metadata?: { namespace?: string };
      spec?: {
        template?: {
          spec?: {
            domain?: {
              cpu?: { cores?: number };
              memory?: { guest?: string };
            };
            networks?: Array<{
              name?: string;
              multus?: { networkName?: string };
            }>;
          };
        };
      };
    };
  };
  status?: {
    ready?: boolean;
    addresses?: Address[];
    conditions?: Condition[];
  };
};

type KubeVm = {
  metadata?: { name?: string; namespace?: string };
  status?: { printableStatus?: string; ready?: boolean };
};

type KubeService = {
  spec?: { clusterIP?: string; type?: string };
  status?: { loadBalancer?: { ingress?: Array<{ ip?: string; hostname?: string }> } };
};

const EMPTY_REPLICAS: KubeClusterReplicaCounts = {
  desired: 0,
  replicas: 0,
  ready: 0,
  available: 0,
  upToDate: 0,
};

const CAPI_VERSIONS = [CAPI_VERSION, CAPI_VERSION_FALLBACK];

/** Cached preferred CAPI core version per management cluster (`null` = CRD missing). */
const capiVersionByCluster = new Map<ClusterId, string | null>();

function conditionOf(
  conditions: Condition[] | undefined,
  type: string,
): Condition | undefined {
  return conditions?.find((c) => c.type === type);
}

function conditionTrue(conditions: Condition[] | undefined, type: string): boolean {
  return conditionOf(conditions, type)?.status === "True";
}

function mapConditions(conditions?: Condition[]): VmCondition[] {
  return (conditions ?? []).map((c) => ({
    type: c.type ?? "Unknown",
    status: c.status ?? "Unknown",
    reason: c.reason,
    message: c.message,
    lastTransitionTime: c.lastTransitionTime,
  }));
}

function mapReplicas(r?: ReplicaStatus): KubeClusterReplicaCounts {
  if (!r) return { ...EMPTY_REPLICAS };
  return {
    desired: r.desiredReplicas ?? 0,
    replicas: r.replicas ?? 0,
    ready: r.readyReplicas ?? 0,
    available: r.availableReplicas ?? 0,
    upToDate: r.upToDateReplicas ?? 0,
  };
}

function clusterConditions(c: CapiCluster): Condition[] {
  return c.status?.conditions ?? c.status?.v1beta2?.conditions ?? [];
}

function clusterControlPlaneReplicas(c: CapiCluster): KubeClusterReplicaCounts {
  return mapReplicas(c.status?.controlPlane ?? c.status?.v1beta2?.controlPlane);
}

function clusterWorkerReplicas(c: CapiCluster): KubeClusterReplicaCounts {
  return mapReplicas(c.status?.workers ?? c.status?.v1beta2?.workers);
}

function formatEndpoint(ep?: { host?: string; port?: number }): string | undefined {
  const host = ep?.host?.trim();
  if (!host) return undefined;
  if (ep?.port == null) return host;
  return `${host}:${ep.port}`;
}

function deriveStatus(c: CapiCluster): KubeClusterStatus {
  const phase = (c.status?.phase ?? "").trim();
  const conditions = clusterConditions(c);
  const paused = c.spec?.paused === true || conditionTrue(conditions, "Paused");

  if (/^delet/i.test(phase) || conditionTrue(conditions, "Deleting")) {
    return "Deleting";
  }
  if (/fail/i.test(phase)) return "Failed";
  if (paused) return "Paused";
  if (conditionTrue(conditions, "Available") || conditionTrue(conditions, "Ready")) {
    return "Ready";
  }
  if (/^pending$/i.test(phase) || /^provisioning$/i.test(phase)) {
    return phase;
  }
  if (phase) return "NotReady";
  return "Unknown";
}

function stripNoisyMeta(input?: Record<string, string>): Record<string, string> {
  if (!input) return {};
  return Object.fromEntries(
    Object.entries(input).filter(
      ([k]) =>
        !k.startsWith("kubectl.kubernetes.io/") &&
        !k.startsWith("argocd.argoproj.io/") &&
        k !== "cluster.x-k8s.io/conversion-data",
    ),
  );
}

function isControlPlane(labels?: Record<string, string>): boolean {
  return labels != null && CAPI_LABEL_CONTROL_PLANE in labels;
}

function parseKubevirtProviderID(
  id?: string,
): { namespace: string; name: string } | undefined {
  const raw = id?.trim();
  if (!raw) return undefined;
  const match = /^kubevirt:\/\/([^/]+)\/([^/]+)$/.exec(raw);
  if (!match) return undefined;
  return { namespace: match[1]!, name: match[2]! };
}

function parseMultusNetwork(
  networkName: string,
  defaultNs: string,
): { namespace: string; name: string } {
  const trimmed = networkName.trim();
  const slash = trimmed.indexOf("/");
  if (slash > 0) {
    return {
      namespace: trimmed.slice(0, slash),
      name: trimmed.slice(slash + 1),
    };
  }
  return { namespace: defaultNs, name: trimmed };
}

function machineSize(kvm?: KubevirtMachine): string | undefined {
  const domain = kvm?.spec?.virtualMachineTemplate?.spec?.template?.spec?.domain;
  const cores = domain?.cpu?.cores;
  const memory = domain?.memory?.guest?.trim();
  if (cores == null && !memory) return undefined;
  const cpu = cores != null ? `${cores}c` : "—";
  return `${cpu} / ${memory || "—"}`;
}

function firstInternalIp(addresses?: Address[]): string | undefined {
  if (!addresses?.length) return undefined;
  const internal = addresses.find((a) => a.type === "InternalIP" && a.address?.trim());
  return (internal?.address ?? addresses.find((a) => a.address?.trim())?.address)?.trim();
}

function readyConditionMessage(conditions?: Condition[]): string | undefined {
  const ready = conditionOf(conditions, "Ready");
  const msg = ready?.message?.trim();
  if (!msg) return undefined;
  const first = msg.split("\n").find((line) => line.trim());
  return first?.replace(/^\*\s*/, "").trim() || undefined;
}

async function withCapiVersion<T>(
  cluster: ClusterId,
  fn: (version: string) => Promise<T>,
): Promise<T | undefined> {
  const cached = capiVersionByCluster.get(cluster);
  if (cached === null) return undefined;
  const versions = cached ? [cached] : CAPI_VERSIONS;

  let lastNotFound = false;
  for (const version of versions) {
    try {
      const result = await fn(version);
      capiVersionByCluster.set(cluster, version);
      return result;
    } catch (err) {
      if (isNotFoundError(err)) {
        lastNotFound = true;
        continue;
      }
      throw err;
    }
  }
  if (lastNotFound && !cached) {
    capiVersionByCluster.set(cluster, null);
  }
  return undefined;
}

async function listCapiCustomObjects<T>(
  cluster: ClusterId,
  plural: string,
  opts?: { namespace?: string; labelSelector?: string },
): Promise<T[]> {
  const { custom } = getClusterClients(cluster);
  const namespace = opts?.namespace;
  const labelSelector = opts?.labelSelector;
  const items = await withCapiVersion(cluster, async (version) => {
    const res = namespace
      ? ((await custom.listNamespacedCustomObject({
          group: CAPI_GROUP,
          version,
          namespace,
          plural,
          ...(labelSelector ? { labelSelector } : {}),
        })) as { items?: T[] })
      : ((await custom.listClusterCustomObject({
          group: CAPI_GROUP,
          version,
          plural,
          ...(labelSelector ? { labelSelector } : {}),
        })) as { items?: T[] });
    return res.items ?? [];
  });
  return items ?? [];
}

async function getCapiCustomObject<T>(
  cluster: ClusterId,
  plural: string,
  namespace: string,
  name: string,
): Promise<T | undefined> {
  const { custom } = getClusterClients(cluster);
  return withCapiVersion(cluster, async (version) => {
    return (await custom.getNamespacedCustomObject({
      group: CAPI_GROUP,
      version,
      namespace,
      plural,
      name,
    })) as T;
  });
}

async function listControlPlaneObjects<T>(
  cluster: ClusterId,
  opts?: { namespace?: string; labelSelector?: string },
): Promise<T[]> {
  const { custom } = getClusterClients(cluster);
  const namespace = opts?.namespace;
  const labelSelector = opts?.labelSelector;
  const items = await withCapiVersion(cluster, async (version) => {
    try {
      const res = namespace
        ? ((await custom.listNamespacedCustomObject({
            group: CAPI_CONTROLPLANE_GROUP,
            version,
            namespace,
            plural: CAPI_KUBEADM_CONTROL_PLANE_PLURAL,
            ...(labelSelector ? { labelSelector } : {}),
          })) as { items?: T[] })
        : ((await custom.listClusterCustomObject({
            group: CAPI_CONTROLPLANE_GROUP,
            version,
            plural: CAPI_KUBEADM_CONTROL_PLANE_PLURAL,
            ...(labelSelector ? { labelSelector } : {}),
          })) as { items?: T[] });
      return res.items ?? [];
    } catch (err) {
      if (isNotFoundError(err)) return [] as T[];
      throw err;
    }
  });
  return items ?? [];
}

async function getControlPlaneObject<T>(
  cluster: ClusterId,
  namespace: string,
  name: string,
): Promise<T | undefined> {
  const { custom } = getClusterClients(cluster);
  return withCapiVersion(cluster, async (version) => {
    try {
      return (await custom.getNamespacedCustomObject({
        group: CAPI_CONTROLPLANE_GROUP,
        version,
        namespace,
        plural: CAPI_KUBEADM_CONTROL_PLANE_PLURAL,
        name,
      })) as T;
    } catch (err) {
      if (isNotFoundError(err)) return undefined;
      throw err;
    }
  });
}

async function getKubevirtCluster(
  cluster: ClusterId,
  namespace: string,
  name: string,
): Promise<KubevirtCluster | undefined> {
  const { custom } = getClusterClients(cluster);
  try {
    return (await custom.getNamespacedCustomObject({
      group: CAPK_GROUP,
      version: CAPK_VERSION,
      namespace,
      plural: CAPK_CLUSTER_PLURAL,
      name,
    })) as KubevirtCluster;
  } catch (err) {
    if (isNotFoundError(err) || isForbiddenError(err)) return undefined;
    throw err;
  }
}

async function listKubevirtMachines(
  cluster: ClusterId,
  namespace: string,
  clusterName: string,
): Promise<KubevirtMachine[]> {
  const { custom } = getClusterClients(cluster);
  try {
    const res = (await custom.listNamespacedCustomObject({
      group: CAPK_GROUP,
      version: CAPK_VERSION,
      namespace,
      plural: CAPK_MACHINE_PLURAL,
      labelSelector: `${CAPI_LABEL_CLUSTER_NAME}=${clusterName}`,
    })) as { items?: KubevirtMachine[] };
    return res.items ?? [];
  } catch (err) {
    if (isNotFoundError(err) || isForbiddenError(err)) return [];
    throw err;
  }
}

async function listClusterVms(
  cluster: ClusterId,
  namespace: string,
  clusterName: string,
): Promise<KubeVm[]> {
  const { custom } = getClusterClients(cluster);
  try {
    const res = (await custom.listNamespacedCustomObject({
      group: "kubevirt.io",
      version: "v1",
      namespace,
      plural: "virtualmachines",
      labelSelector: `${CAPI_LABEL_CLUSTER_NAME}=${clusterName}`,
    })) as { items?: KubeVm[] };
    return res.items ?? [];
  } catch {
    return [];
  }
}

async function getLoadBalancerService(
  cluster: ClusterId,
  namespace: string,
  name: string,
): Promise<KubeService | undefined> {
  const { core } = getClusterClients(cluster);
  try {
    return (await core.readNamespacedService({
      name: `${name}-lb`,
      namespace,
    })) as KubeService;
  } catch {
    return undefined;
  }
}

async function vpcNamesInNamespace(
  cluster: ClusterId,
  namespace: string,
): Promise<Set<string>> {
  const { custom } = getClusterClients(cluster);
  try {
    const res = (await custom.listNamespacedCustomObject({
      group: "kmc.ianunruh.com",
      version: "v1alpha1",
      namespace,
      plural: "vpcs",
    })) as { items?: Array<{ metadata?: { name?: string } }> };
    const names = new Set<string>();
    for (const item of res.items ?? []) {
      const n = item.metadata?.name;
      if (n) names.add(n);
    }
    return names;
  } catch {
    return new Set();
  }
}

function mapSummary(
  cluster: ClusterId,
  c: CapiCluster,
  version?: string,
): KubeClusterSummary {
  const conditions = clusterConditions(c);
  const infrastructureReady =
    c.status?.infrastructureReady === true ||
    c.status?.initialization?.infrastructureProvisioned === true ||
    conditionTrue(conditions, "InfrastructureReady");
  const controlPlaneReady =
    c.status?.controlPlaneReady === true ||
    c.status?.initialization?.controlPlaneInitialized === true ||
    conditionTrue(conditions, "ControlPlaneInitialized") ||
    conditionTrue(conditions, "ControlPlaneAvailable");

  return {
    cluster,
    namespace: c.metadata?.namespace ?? "default",
    name: c.metadata?.name ?? "unknown",
    status: deriveStatus(c),
    phase: c.status?.phase?.trim() || "Unknown",
    version: version ?? (c.spec?.topology?.version?.trim() || undefined),
    controlPlaneReady,
    infrastructureReady,
    controlPlane: clusterControlPlaneReplicas(c),
    workers: clusterWorkerReplicas(c),
    endpoint: formatEndpoint(c.spec?.controlPlaneEndpoint),
    paused: c.spec?.paused === true || conditionTrue(conditions, "Paused"),
    age: c.metadata?.creationTimestamp ?? "",
  };
}

function mapControlPlane(
  ref: ObjectRef | undefined,
  kcp?: KubeadmControlPlane,
): KubeClusterControlPlane | undefined {
  if (!ref?.name && !kcp) return undefined;
  const conditions = kcp?.status?.conditions;
  return {
    kind: ref?.kind || CAPI_KUBEADM_CONTROL_PLANE_KIND,
    name: kcp?.metadata?.name || ref?.name || "unknown",
    version: kcp?.status?.version || kcp?.spec?.version,
    initialized:
      kcp?.status?.initialized === true || conditionTrue(conditions, "Initialized"),
    replicas: mapReplicas({
      desiredReplicas: kcp?.spec?.replicas,
      replicas: kcp?.status?.replicas,
      readyReplicas: kcp?.status?.readyReplicas,
      availableReplicas: kcp?.status?.availableReplicas,
      upToDateReplicas: kcp?.status?.upToDateReplicas,
    }),
  };
}

function mapInfrastructure(
  ref: ObjectRef | undefined,
  kvCluster?: KubevirtCluster,
  lb?: KubeService,
): KubeClusterInfrastructure | undefined {
  if (!ref?.name && !kvCluster) return undefined;
  const anns = kvCluster?.spec?.controlPlaneServiceTemplate?.metadata?.annotations ?? {};
  const hostname = anns["external-dns.alpha.kubernetes.io/hostname"]?.trim() || undefined;
  const lbIp =
    lb?.status?.loadBalancer?.ingress?.[0]?.ip?.trim() ||
    lb?.status?.loadBalancer?.ingress?.[0]?.hostname?.trim() ||
    lb?.spec?.clusterIP?.trim() ||
    undefined;

  return {
    kind: ref?.kind || CAPK_CLUSTER_KIND,
    name: kvCluster?.metadata?.name || ref?.name || "unknown",
    ready:
      kvCluster?.status?.ready === true ||
      conditionTrue(kvCluster?.status?.conditions, "Ready"),
    controlPlaneServiceType:
      kvCluster?.spec?.controlPlaneServiceTemplate?.spec?.type || lb?.spec?.type,
    controlPlaneHostname: hostname,
    loadBalancerIp: lbIp,
  };
}

function mapNetwork(
  c: CapiCluster,
  kvms: KubevirtMachine[],
  vpcNames: Set<string>,
): KubeClusterNetwork | undefined {
  const pods = c.spec?.clusterNetwork?.pods?.cidrBlocks ?? [];
  const services = c.spec?.clusterNetwork?.services?.cidrBlocks ?? [];
  const serviceDomain = c.spec?.clusterNetwork?.serviceDomain?.trim() || undefined;
  const defaultNs = c.metadata?.namespace ?? "default";

  const attachments: KubeClusterNetwork["attachments"] = [];
  const seen = new Set<string>();
  for (const kvm of kvms) {
    const nets = kvm.spec?.virtualMachineTemplate?.spec?.template?.spec?.networks ?? [];
    for (const net of nets) {
      const raw = net.multus?.networkName;
      if (!raw?.trim()) continue;
      const parsed = parseMultusNetwork(raw, defaultNs);
      const key = `${parsed.namespace}/${parsed.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      attachments.push({
        ...parsed,
        vpc: parsed.namespace === defaultNs && vpcNames.has(parsed.name),
      });
    }
  }

  if (
    pods.length === 0 &&
    services.length === 0 &&
    !serviceDomain &&
    attachments.length === 0
  ) {
    return undefined;
  }
  return { podCidrs: pods, serviceCidrs: services, serviceDomain, attachments };
}

function mapMachine(
  cluster: ClusterId,
  machine: CapiMachine,
  kvm?: KubevirtMachine,
  vm?: KubeVm,
): KubeClusterMachine {
  const labels = machine.metadata?.labels ?? {};
  const controlPlane = isControlPlane(labels);
  const provider =
    parseKubevirtProviderID(machine.spec?.providerID) ??
    parseKubevirtProviderID(kvm?.spec?.providerID);
  const vmNamespace =
    provider?.namespace ||
    kvm?.spec?.virtualMachineTemplate?.metadata?.namespace ||
    kvm?.metadata?.namespace ||
    machine.metadata?.namespace;
  const vmName = provider?.name || kvm?.metadata?.name || vm?.metadata?.name;

  return {
    cluster,
    namespace: machine.metadata?.namespace ?? "default",
    name: machine.metadata?.name ?? "unknown",
    role: controlPlane ? "control-plane" : "worker",
    deploymentName: controlPlane
      ? undefined
      : labels[CAPI_LABEL_MACHINE_DEPLOYMENT] || undefined,
    phase: machine.status?.phase?.trim() || "Unknown",
    version: machine.spec?.version?.trim() || undefined,
    ready: conditionTrue(machine.status?.conditions, "Ready"),
    nodeName: machine.status?.nodeRef?.name,
    internalIp:
      firstInternalIp(machine.status?.addresses) ??
      firstInternalIp(kvm?.status?.addresses),
    vmName,
    vmNamespace,
    vmStatus: vm?.status?.printableStatus,
    size: machineSize(kvm),
    message: readyConditionMessage(machine.status?.conditions ?? kvm?.status?.conditions),
    age: machine.metadata?.creationTimestamp ?? "",
  };
}

function mapMachineDeployment(md: CapiMachineDeployment): KubeClusterMachineDeployment {
  return {
    name: md.metadata?.name ?? "unknown",
    phase: md.status?.phase?.trim() || "Unknown",
    version: md.spec?.template?.spec?.version?.trim() || undefined,
    replicas: mapReplicas({
      desiredReplicas: md.spec?.replicas,
      replicas: md.status?.replicas,
      readyReplicas: md.status?.readyReplicas,
      availableReplicas: md.status?.availableReplicas,
      upToDateReplicas: md.status?.upToDateReplicas,
    }),
    age: md.metadata?.creationTimestamp ?? "",
  };
}

function versionFromKcps(
  kcps: KubeadmControlPlane[],
  namespace: string,
  clusterName: string,
): string | undefined {
  const match = kcps.find((kcp) => {
    const ns = kcp.metadata?.namespace ?? "";
    const label = kcp.metadata?.labels?.[CAPI_LABEL_CLUSTER_NAME];
    return ns === namespace && label === clusterName;
  });
  return match?.spec?.version?.trim() || match?.status?.version?.trim();
}

export async function listKubeClusters(clusterFilter?: ClusterId): Promise<{
  items: KubeClusterSummary[];
  clusters: Awaited<ReturnType<typeof listClusters>>;
}> {
  const contexts = clusterFilter ? [clusterFilter] : getConfiguredContexts();
  const clusters = await listClusters();
  const byId = new Map(clusters.map((c) => [c.id, c]));
  const items: KubeClusterSummary[] = [];

  await Promise.all(
    contexts.map(async (id) => {
      const cluster = byId.get(id);
      if (cluster && !cluster.reachable) return;
      try {
        const [capiClusters, kcps] = await Promise.all([
          listCapiCustomObjects<CapiCluster>(id, CAPI_CLUSTER_PLURAL),
          listControlPlaneObjects<KubeadmControlPlane>(id).catch(() => []),
        ]);
        for (const c of capiClusters) {
          const ns = c.metadata?.namespace ?? "default";
          const name = c.metadata?.name ?? "";
          items.push(mapSummary(id, c, versionFromKcps(kcps, ns, name)));
        }
      } catch (err) {
        if (isNotFoundError(err) || isForbiddenError(err)) return;
        if (cluster) {
          cluster.reachable = false;
          cluster.error = formatError(err);
        }
      }
    }),
  );

  items.sort((a, b) => {
    const c = a.cluster.localeCompare(b.cluster);
    if (c) return c;
    const n = a.namespace.localeCompare(b.namespace);
    if (n) return n;
    return a.name.localeCompare(b.name);
  });

  return { items, clusters };
}

export async function getKubeCluster(
  cluster: ClusterId,
  namespace: string,
  name: string,
): Promise<KubeClusterDetail> {
  let obj: CapiCluster | undefined;
  try {
    obj = await getCapiCustomObject<CapiCluster>(
      cluster,
      CAPI_CLUSTER_PLURAL,
      namespace,
      name,
    );
  } catch (err) {
    if (err instanceof Response) throw err;
    const msg = formatError(err);
    if (/not found|404/i.test(msg)) {
      throw new Response(`Cluster ${namespace}/${name} not found on ${cluster}`, {
        status: 404,
      });
    }
    throw err;
  }
  if (!obj) {
    throw new Response(`Cluster ${namespace}/${name} not found on ${cluster}`, {
      status: 404,
    });
  }

  const selector = `${CAPI_LABEL_CLUSTER_NAME}=${name}`;
  const cpRef = obj.spec?.controlPlaneRef;
  const infraRef = obj.spec?.infrastructureRef;

  const [machines, deployments, kvms, vms, kcp, kvCluster, lb, vpcNames] =
    await Promise.all([
      listCapiCustomObjects<CapiMachine>(cluster, CAPI_MACHINE_PLURAL, {
        namespace,
        labelSelector: selector,
      }),
      listCapiCustomObjects<CapiMachineDeployment>(
        cluster,
        CAPI_MACHINE_DEPLOYMENT_PLURAL,
        { namespace, labelSelector: selector },
      ),
      listKubevirtMachines(cluster, namespace, name),
      listClusterVms(cluster, namespace, name),
      cpRef?.kind === CAPI_KUBEADM_CONTROL_PLANE_KIND && cpRef.name
        ? getControlPlaneObject<KubeadmControlPlane>(cluster, namespace, cpRef.name)
        : Promise.resolve(undefined),
      infraRef?.kind === CAPK_CLUSTER_KIND && infraRef.name
        ? getKubevirtCluster(cluster, namespace, infraRef.name)
        : Promise.resolve(undefined),
      getLoadBalancerService(cluster, namespace, name),
      vpcNamesInNamespace(cluster, namespace),
    ]);

  const kvmByName = new Map<string, KubevirtMachine>();
  for (const kvm of kvms) {
    const n = kvm.metadata?.name;
    if (n) kvmByName.set(n, kvm);
  }
  const vmByName = new Map<string, KubeVm>();
  for (const vm of vms) {
    const n = vm.metadata?.name;
    if (n) vmByName.set(n, vm);
  }

  const mappedMachines = machines
    .map((m) => {
      const n = m.metadata?.name ?? "";
      const kvm =
        kvmByName.get(m.spec?.infrastructureRef?.name ?? "") ?? kvmByName.get(n);
      const vmName = kvm?.metadata?.name ?? n;
      return mapMachine(cluster, m, kvm, vmByName.get(vmName));
    })
    .sort((a, b) => {
      if (a.role !== b.role) {
        return a.role === "control-plane" ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    });

  const version =
    obj.spec?.topology?.version?.trim() ||
    kcp?.spec?.version?.trim() ||
    kcp?.status?.version?.trim() ||
    mappedMachines.find((m) => m.version)?.version;

  const summary = mapSummary(cluster, obj, version);
  const conditions = clusterConditions(obj);

  return {
    ...summary,
    uid: obj.metadata?.uid,
    labels: stripNoisyMeta(obj.metadata?.labels),
    annotations: stripNoisyMeta(obj.metadata?.annotations),
    conditions: mapConditions(conditions),
    clusterClass: obj.spec?.topology?.class?.trim() || undefined,
    failureMessage: obj.status?.failureMessage?.trim() || undefined,
    controlPlaneRef: mapControlPlane(cpRef, kcp),
    infrastructure: mapInfrastructure(infraRef, kvCluster, lb),
    network: mapNetwork(obj, kvms, vpcNames),
    machineDeployments: deployments
      .map(mapMachineDeployment)
      .sort((a, b) => a.name.localeCompare(b.name)),
    machines: mappedMachines,
  };
}

export async function getKubeClusterYaml(
  cluster: ClusterId,
  namespace: string,
  name: string,
): Promise<string> {
  const version =
    capiVersionByCluster.get(cluster) ||
    (await withCapiVersion(cluster, async (v) => v)) ||
    CAPI_VERSION;
  return getCustomObjectYaml({
    cluster,
    group: CAPI_GROUP,
    version,
    plural: CAPI_CLUSTER_PLURAL,
    namespace,
    name,
  });
}

/** Involved objects for the cluster Events tab (name + kind pairs). */
export function kubeClusterEventMatch(detail: KubeClusterDetail): Array<{
  name: string;
  kind: string;
}> {
  const match: Array<{ name: string; kind: string }> = [
    { name: detail.name, kind: "Cluster" },
  ];
  if (detail.infrastructure) {
    match.push({
      name: detail.infrastructure.name,
      kind: detail.infrastructure.kind,
    });
    match.push({ name: `${detail.name}-lb`, kind: "Service" });
  }
  if (detail.controlPlaneRef) {
    match.push({
      name: detail.controlPlaneRef.name,
      kind: detail.controlPlaneRef.kind,
    });
  }
  for (const md of detail.machineDeployments) {
    match.push({ name: md.name, kind: "MachineDeployment" });
  }
  for (const m of detail.machines) {
    match.push({ name: m.name, kind: "Machine" });
    if (m.vmName) {
      match.push({ name: m.vmName, kind: CAPK_MACHINE_KIND });
      match.push({ name: m.vmName, kind: "VirtualMachine" });
      match.push({ name: m.vmName, kind: "VirtualMachineInstance" });
    }
  }
  return match;
}
