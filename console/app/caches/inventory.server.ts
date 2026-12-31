import { KMC_LABEL_SIZE } from "~/lib/k8s/constants";
import {
  mapCrConditions,
  type Condition,
  type ObjectMeta,
} from "~/lib/k8s/networking-cr.server";
import { CACHE_LABELS } from "./template.server";

type SecretKey = { name: string; key: string };
type Node = { name: string; host?: string; role?: string; reachable?: boolean };
type Resources = { requests?: Record<string, string>; limits?: Record<string, string> };
export type Valkey = {
  kind: "Valkey";
  metadata: ObjectMeta;
  spec: {
    standalone?: boolean;
    image?: string;
    anonymousAuth?: boolean;
    servicePassword?: SecretKey;
    prometheus?: boolean;
    serviceMonitor?: boolean;
    tls?: boolean;
    extraConfig?: string;
    storage?: { spec?: { resources?: Resources; storageClassName?: string } };
    persistence?: { mode: string };
    emptyDir?: object;
    resources?: Resources;
    persistentVolumeClaimRetentionPolicy?: { whenDeleted?: string };
  };
  status?: {
    ready?: boolean;
    observedGeneration?: number;
    conditions?: Condition[];
    nodes?: Node[];
    workload?: { valkeyImage?: string };
    persistence?: { mode: string };
    liveConfig?: { directive: string; value: string }[];
  };
};

export type Deployment = {
  kind: "Deployment";
  metadata: ObjectMeta;
  spec: {
    replicas?: number;
    template: {
      spec: {
        containers: {
          name: string;
          image?: string;
          resources?: Resources;
          env?: { name: string; valueFrom?: { secretKeyRef?: SecretKey } }[];
        }[];
        volumes?: {
          name?: string;
          secret?: { secretName: string };
          persistentVolumeClaim?: { claimName: string };
        }[];
      };
    };
  };
  status?: {
    readyReplicas?: number;
    conditions?: Condition[];
    observedGeneration?: number;
  };
};

export function isValkeyDeployment(d: {
  metadata: { labels?: ObjectMeta["labels"]; ownerReferences?: { kind: string }[] };
  spec?: { template?: Deployment["spec"]["template"] };
}) {
  const labels = d.metadata.labels;
  return (
    labels?.["app.kubernetes.io/name"] === "valkey" &&
    labels["helm.sh/chart"]?.startsWith("valkey-") &&
    !d.metadata.ownerReferences?.some((o) => o.kind === "Valkey") &&
    d.spec?.template?.spec.containers.some((c) => c.name === "valkey")
  );
}

function ownership(resource: Valkey | Deployment) {
  const { labels, annotations, ownerReferences } = resource.metadata;
  const app =
    annotations?.["argocd.argoproj.io/tracking-id"]?.split(":")[0] ||
    labels?.["argocd.argoproj.io/instance"] ||
    labels?.["kustomize.toolkit.fluxcd.io/name"] ||
    labels?.["helm.toolkit.fluxcd.io/name"];
  if (app) return { owner: "GitOps", app } as const;
  if (
    resource.kind === "Valkey" &&
    !ownerReferences?.length &&
    Object.entries(CACHE_LABELS).every(([k, v]) => labels?.[k] === v)
  ) {
    return { owner: "KMC" } as const;
  }
  return { owner: "External" } as const;
}

function configValue(cr: Valkey, directive: string) {
  const live = cr.status?.liveConfig?.find((c) => c.directive === directive)?.value;
  if (live) return live;
  return cr.spec.extraConfig
    ?.split("\n")
    .map((line) => line.trim().split(/\s+/))
    .find(([key]) => key === directive)?.[1];
}

export function cacheStatus(
  metadata: Pick<ObjectMeta, "deletionTimestamp" | "generation">,
  status: (NonNullable<Deployment["status"]> & NonNullable<Valkey["status"]>) | undefined,
  deploymentReplicas?: number,
) {
  if (metadata.deletionTimestamp) return "Deleting";
  if (deploymentReplicas === 0) return "Stopped";
  if (
    status?.observedGeneration != null &&
    status.observedGeneration !== metadata.generation
  )
    return "Progressing";
  if (
    status?.conditions?.some(
      (c) =>
        (c.type === "Degraded" && c.status === "True") ||
        c.reason === "ProgressDeadlineExceeded",
    )
  )
    return "Degraded";
  const ready =
    deploymentReplicas == null
      ? status?.ready
      : (status?.readyReplicas ?? 0) >= deploymentReplicas;
  return ready ? "Ready" : "Progressing";
}

export function summarizeCache(cluster: string, resource: Valkey | Deployment) {
  const { metadata: m, status } = resource;
  const { name, namespace } = m;
  if (!name || !namespace) throw new Error("Cache has no identity.");
  const cr = resource.kind === "Valkey" ? resource : undefined;
  const deployment = resource.kind === "Deployment" ? resource : undefined;
  const pod = deployment?.spec.template.spec;
  const server = pod?.containers.find((c) => c.name === "valkey");
  const exporter = pod?.containers.find((c) => c.name === "metrics");
  const conditions = mapCrConditions(status?.conditions);
  const image = cr?.status?.workload?.valkeyImage || cr?.spec.image || server?.image;
  const secret = cr
    ? cr.spec.anonymousAuth
      ? undefined
      : (cr.spec.servicePassword ?? { name, key: "password" })
    : exporter?.env?.find((e) => e.name === "REDIS_PASSWORD")?.valueFrom?.secretKeyRef;
  const aclSecret = pod?.volumes?.find((v) => v.name === "valkey-users-secret")?.secret
    ?.secretName;
  const pvc = pod?.volumes?.find((v) => v.persistentVolumeClaim)?.persistentVolumeClaim;
  const storage = cr?.spec.storage?.spec;
  const mode = cr?.status?.persistence?.mode ?? cr?.spec.persistence?.mode;
  const { owner, app } = ownership(resource);
  return {
    cluster,
    namespace,
    name,
    uid: m.uid,
    age: m.creationTimestamp ?? "",
    kind: resource.kind,
    owner,
    app,
    status: cacheStatus(
      m,
      status,
      deployment ? (deployment.spec.replicas ?? 1) : undefined,
    ),
    conditions,
    source: cr ? "Operator" : "Helm",
    size: m.labels?.[KMC_LABEL_SIZE],
    image,
    version:
      m.labels?.["app.kubernetes.io/version"] ??
      image?.split("@")[0].split("/").pop()?.split(":")[1],
    topology: cr && !cr.spec.standalone ? "Cluster" : "Standalone",
    persistence:
      mode === "none"
        ? "Ephemeral"
        : (mode?.toUpperCase() ??
          (pvc ? "PVC" : cr?.spec.emptyDir ? "Ephemeral" : cr ? "RDB" : "Unknown")),
    storage: storage?.resources?.requests?.storage ?? pvc?.claimName,
    storageClass: storage?.storageClassName,
    deleteVolume: cr?.spec.persistentVolumeClaimRetentionPolicy?.whenDeleted === "Delete",
    memoryLimit: cr?.spec.resources?.limits?.memory ?? server?.resources?.limits?.memory,
    maxmemory: cr ? configValue(cr, "maxmemory") : undefined,
    eviction: cr ? configValue(cr, "maxmemory-policy") : undefined,
    nodes:
      cr?.status?.nodes?.map(({ name, host, role, reachable }) => ({
        name,
        host,
        role,
        reachable,
      })) ?? [],
    monitored: cr ? !!(cr.spec.prometheus && cr.spec.serviceMonitor) : !!exporter,
    host: `${name}.${namespace}.svc`,
    port: 6379,
    tls: !!cr?.spec.tls,
    secret: secret
      ? { name: secret.name, key: secret.key }
      : aclSecret
        ? { name: aclSecret, key: undefined }
        : undefined,
    anonymous: !!cr?.spec.anonymousAuth,
    generatedPassword:
      owner === "KMC" && !!cr && !cr.spec.anonymousAuth && !cr.spec.servicePassword,
  };
}
export type CacheSummary = ReturnType<typeof summarizeCache>;

// A migration can briefly leave both resources behind the same service.
export function cacheInventory(
  cluster: string,
  crs: Valkey[],
  deployments: Deployment[],
) {
  const instances = new Map<string, CacheSummary>();
  for (const resource of [...deployments.filter(isValkeyDeployment), ...crs]) {
    const cache = summarizeCache(cluster, resource);
    instances.set(cache.namespace + "/" + cache.name, cache);
  }
  return [...instances.values()];
}
