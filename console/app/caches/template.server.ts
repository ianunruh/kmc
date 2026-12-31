import { validateDns1123Label } from "~/lib/format";
import {
  KMC_LABEL_NAMESPACE,
  KMC_LABEL_RESOURCE,
  KMC_LABEL_SIZE,
  KMC_MANAGED_BY,
  MANAGED_BY_LABEL,
} from "~/lib/k8s/constants";
import { CACHE_SIZES, type CacheId } from "./options";

export const CACHE_ALLOWED_LABEL = `${KMC_LABEL_NAMESPACE}/cache-allowed`;
export const CACHE_LABELS = {
  [MANAGED_BY_LABEL]: KMC_MANAGED_BY,
  [KMC_LABEL_RESOURCE]: "cache",
};

export type CacheInput = CacheId & { size: string; persistence: string };

export function buildCacheManifest({ name, namespace, size, persistence }: CacheInput) {
  // The operator appends "-headless" to a Service name.
  if (validateDns1123Label(name) || !/^[a-z]/.test(name) || name.length > 54) {
    throw new Error(
      "Use up to 54 lowercase letters, numbers or hyphens. Start with a letter and end with a letter or number.",
    );
  }
  if (validateDns1123Label(namespace)) throw new Error("Choose a valid namespace.");
  if (!Object.hasOwn(CACHE_SIZES, size)) throw new Error("Choose a cache size.");
  if (persistence !== "none" && persistence !== "aof")
    throw new Error("Choose a persistence mode.");
  const preset = CACHE_SIZES[size as keyof typeof CACHE_SIZES];
  const persistent = persistence === "aof";
  return {
    apiVersion: "hyperspike.io/v1",
    kind: "Valkey",
    metadata: { name, namespace, labels: { ...CACHE_LABELS, [KMC_LABEL_SIZE]: size } },
    spec: {
      standalone: true,
      nodes: 1,
      replicas: 0,
      anonymousAuth: false,
      resources: {
        requests: { cpu: preset.cpu, memory: `${preset.memory}Mi` },
        limits: { cpu: preset.cpuLimit, memory: `${preset.memory * 2}Mi` },
      },
      extraConfig: `maxmemory ${preset.memory}mb\nmaxmemory-policy ${persistent ? "noeviction" : "allkeys-lru"}\n`,
      persistence: { mode: persistence },
      ...(persistent
        ? {
            storage: {
              spec: {
                accessModes: ["ReadWriteOnce"],
                resources: { requests: { storage: preset.storage } },
              },
            },
            persistentVolumeClaimRetentionPolicy: { whenDeleted: "Delete" },
          }
        : { emptyDir: {} }),
      networkPolicy: {
        enabled: true,
        metrics: [
          {
            namespaceSelector: {
              matchLabels: { "kubernetes.io/metadata.name": "monitoring" },
            },
          },
        ],
      },
      prometheus: true,
      serviceMonitor: true,
    },
  };
}
