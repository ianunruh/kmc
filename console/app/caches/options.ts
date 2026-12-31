import { withSearch } from "~/lib/search-params";

export type CacheId = { cluster: string; namespace: string; name: string };

export const CACHE_SIZES = {
  small: { label: "Small", memory: 128, cpu: "50m", cpuLimit: "500m", storage: "1Gi" },
  medium: { label: "Medium", memory: 512, cpu: "200m", cpuLimit: "1", storage: "4Gi" },
  large: { label: "Large", memory: 2048, cpu: "500m", cpuLimit: "2", storage: "16Gi" },
};

// Each application normally has a Service called "valkey" in its own namespace.
export function cacheDisplayName({
  namespace,
  name,
}: Pick<CacheId, "namespace" | "name">) {
  return name === "valkey" ? namespace : `${namespace} / ${name}`;
}

export function cachePath({ cluster, namespace, name }: CacheId) {
  return "/caches/" + [cluster, namespace, name].map(encodeURIComponent).join("/");
}

export function cachesListPath(
  filters: { cluster?: string; namespace?: string; status?: string } = {},
) {
  return withSearch("/caches", filters);
}
