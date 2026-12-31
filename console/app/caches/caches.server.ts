import { formatError } from "~/lib/errors";
import { validateDns1123Label } from "~/lib/format";
import { getClusterClients, listClusterIds } from "~/lib/k8s/clients.server";
import { listClusters } from "~/lib/k8s/cluster-health.server";
import { apiStatusCode } from "~/lib/k8s/networking-cr.server";
import { toResourceYaml } from "~/lib/k8s/yaml.server";
import {
  cacheInventory,
  isValkeyDeployment,
  summarizeCache,
  type Deployment,
  type Valkey,
} from "./inventory.server";
import type { CacheId } from "./options";
import {
  buildCacheManifest,
  CACHE_ALLOWED_LABEL,
  type CacheInput,
} from "./template.server";

const valkeys = { group: "hyperspike.io", version: "v1", plural: "valkeys" };
const deployments = { group: "apps", version: "v1", plural: "deployments" };

function clientsFor({ cluster, namespace, name }: CacheId) {
  if (
    !listClusterIds().includes(cluster) ||
    validateDns1123Label(namespace) ||
    validateDns1123Label(name)
  ) {
    throw new Response("Unknown cache", { status: 404 });
  }
  return getClusterClients(cluster);
}

async function optional<T>(request: Promise<T>) {
  try {
    return await request;
  } catch (error) {
    if (apiStatusCode(error) === 404) return undefined;
    throw error;
  }
}

export async function listCaches(cluster?: string) {
  const clusters = await listClusters();
  const errors: string[] = [];
  const results = await Promise.all(
    clusters
      .filter((c) => c.reachable && (!cluster || c.id === cluster))
      .map(async ({ id }) => {
        const { custom } = getClusterClients(id);
        // Older clusters can have Helm releases without the operator CRD.
        const [crs, legacy] = await Promise.all([
          optional(custom.listClusterCustomObject(valkeys)).catch((error) => {
            errors.push(`${id} · Valkey · ${formatError(error)}`);
          }),
          custom
            .listClusterCustomObject({
              ...deployments,
              labelSelector: "app.kubernetes.io/name=valkey",
            })
            .catch((error) => {
              errors.push(`${id} · Helm · ${formatError(error)}`);
            }),
        ]);
        return cacheInventory(
          id,
          ((crs as { items: Valkey[] } | undefined)?.items ?? []).map((item) => ({
            ...item,
            kind: "Valkey",
          })),
          ((legacy as { items: Deployment[] } | undefined)?.items ?? []).map((item) => ({
            ...item,
            kind: "Deployment",
          })),
        );
      }),
  );
  const items = results
    .flat()
    .sort(
      (a, b) =>
        a.cluster.localeCompare(b.cluster) ||
        a.namespace.localeCompare(b.namespace) ||
        a.name.localeCompare(b.name),
    );
  return { clusters, items, errors };
}

async function readResource(id: CacheId) {
  const { custom } = clientsFor(id);
  const { namespace, name } = id;
  const cr = (await optional(
    custom.getNamespacedCustomObject({ ...valkeys, namespace, name }),
  )) as Valkey | undefined;
  if (cr) return cr;
  const deployment = (await optional(
    custom.getNamespacedCustomObject({ ...deployments, namespace, name }),
  )) as Deployment | undefined;
  if (deployment && isValkeyDeployment(deployment)) return deployment;
  throw new Response("Cache not found", { status: 404 });
}

export async function getCache(id: CacheId) {
  return summarizeCache(id.cluster, await readResource(id));
}

export async function listCacheTargets() {
  const clusters = await listClusters();
  const errors: string[] = [];
  const targets = await Promise.all(
    clusters.map(async ({ id, reachable, error }) => {
      if (!reachable) {
        errors.push(`${id} · ${error ?? "Unreachable"}`);
        return [];
      }
      try {
        const { core } = getClusterClients(id);
        const { items } = await core.listNamespace({
          labelSelector: CACHE_ALLOWED_LABEL + "=true",
        });
        const active = items.flatMap((ns) =>
          ns.metadata?.name &&
          ns.status?.phase === "Active" &&
          !ns.metadata.deletionTimestamp
            ? [ns.metadata.name]
            : [],
        );
        return Promise.all(
          active.map(async (namespace) => {
            try {
              const service = await optional(
                core.readNamespacedService({ namespace, name: "valkey" }),
              );
              return { cluster: id, namespace, defaultTaken: !!service };
            } catch (error) {
              errors.push(`${id}/${namespace} · ${formatError(error)}`);
              return undefined;
            }
          }),
        );
      } catch (err) {
        errors.push(`${id} · ${formatError(err)}`);
        return [];
      }
    }),
  );
  return { targets: targets.flat().filter((t) => t !== undefined), errors };
}

export async function createCache(input: CacheInput) {
  const body = buildCacheManifest(input);
  const { cluster, namespace, name } = input;
  const { custom, core } = clientsFor(input);
  const ns = await core.readNamespace({ name: namespace });
  if (
    ns.metadata?.labels?.[CACHE_ALLOWED_LABEL] !== "true" ||
    ns.status?.phase !== "Active" ||
    ns.metadata.deletionTimestamp
  ) {
    throw new Error("Cache creation is not enabled in this namespace.");
  }
  // Never adopt another app's endpoint, credentials, or retained data.
  const existing = await Promise.all([
    ...[name, name + "-headless", name + "-metrics"].map((service) =>
      optional(core.readNamespacedService({ namespace, name: service })),
    ),
    ...[name, name + ".auth-conf"].map((secret) =>
      optional(core.readNamespacedSecret({ namespace, name: secret })),
    ),
    optional(core.readNamespacedConfigMap({ namespace, name })),
    optional(
      core.readNamespacedPersistentVolumeClaim({
        namespace,
        name: `valkey-data-${name}-0`,
      }),
    ),
    optional(
      custom.getNamespacedCustomObject({
        ...deployments,
        plural: "statefulsets",
        namespace,
        name,
      }),
    ),
    optional(custom.getNamespacedCustomObject({ ...deployments, namespace, name })),
  ]);
  if (existing.some(Boolean))
    throw new Error(
      "This name conflicts with an existing resource or retained cache data. Choose another name.",
    );
  await custom.createNamespacedCustomObject({ ...valkeys, namespace, body });
  return { cluster, namespace, name };
}

export async function deleteCache(id: CacheId, uid: string) {
  const { namespace, name } = id;
  const { custom } = clientsFor(id);
  const cr = (await custom.getNamespacedCustomObject({
    ...valkeys,
    namespace,
    name,
  })) as Valkey;
  if (
    !uid ||
    cr.metadata.uid !== uid ||
    !cr.metadata.resourceVersion ||
    summarizeCache(id.cluster, cr).owner !== "KMC"
  ) {
    throw new Error(
      "Only the original KMC-managed cache can be deleted. Refresh to check ownership.",
    );
  }
  await custom.deleteNamespacedCustomObject({
    ...valkeys,
    namespace,
    name,
    body: { preconditions: { uid, resourceVersion: cr.metadata.resourceVersion } },
  });
}

export async function getCachePassword(id: CacheId, uid: string) {
  const cache = await getCache(id);
  if (!uid || cache.uid !== uid || !cache.generatedPassword)
    throw new Error("Credentials are managed outside KMC.");
  const secret = await optional(
    clientsFor(id).core.readNamespacedSecret({ namespace: id.namespace, name: id.name }),
  );
  if (
    !secret?.metadata?.ownerReferences?.some(
      (o) => o.controller && o.kind === "Valkey" && o.uid === uid,
    ) ||
    !secret.data?.password
  ) {
    throw new Error("The operator has not issued credentials for this cache yet.");
  }
  return Buffer.from(secret.data.password, "base64").toString("utf8");
}

// Only include non-secret fields. Config, pod arguments, annotations and the
// operator's liveConfig can all contain credentials.
export async function getCacheYaml(id: CacheId) {
  const resource = await readResource(id);
  const { name, namespace, labels, uid, creationTimestamp } = resource.metadata;
  const metadata = { name, namespace, labels, uid, creationTimestamp };
  if (resource.kind === "Deployment") {
    const { replicas, template } = resource.spec;
    const containers = template.spec.containers.map(({ name, image, resources }) => ({
      name,
      image,
      resources,
    }));
    return toResourceYaml({
      apiVersion: "apps/v1",
      kind: resource.kind,
      metadata,
      spec: { replicas, template: { spec: { containers } } },
      status: resource.status,
    });
  }
  const {
    standalone,
    image,
    anonymousAuth,
    servicePassword,
    prometheus,
    serviceMonitor,
    tls,
    storage,
    persistence,
    emptyDir,
    resources,
    persistentVolumeClaimRetentionPolicy,
  } = resource.spec;
  return toResourceYaml({
    apiVersion: "hyperspike.io/v1",
    kind: resource.kind,
    metadata,
    spec: {
      standalone,
      image,
      anonymousAuth,
      servicePassword,
      prometheus,
      serviceMonitor,
      tls,
      storage,
      persistence,
      emptyDir,
      resources,
      persistentVolumeClaimRetentionPolicy,
    },
    status: { ready: resource.status?.ready, conditions: resource.status?.conditions },
  });
}
