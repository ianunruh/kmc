import { listClusterIds } from "./k8s/cluster-config.server";
import { tracedLoader } from "./request-traces.server";
import { ALL_CLUSTERS, clusterFromRequest } from "./search-params";
import type { ClusterInfo } from "./types";

const DEFAULT_LIST_CLUSTER = "prod-sjc1";

/** Keep the picker complete while scoping resource queries, counts and alerts together. */
export function resourceListLoader<Data extends { clusters: ClusterInfo[] }>(
  list: (cluster?: string) => Promise<Data>,
) {
  return tracedLoader(async ({ request }: { request: Request }) => {
    const ids = listClusterIds();
    const requested =
      clusterFromRequest(request) ?? ids.find((id) => id === DEFAULT_LIST_CLUSTER);
    const cluster = requested === ALL_CLUSTERS ? undefined : requested;
    if (cluster && !ids.includes(cluster)) {
      throw new Response("Unknown cluster", { status: 404 });
    }
    const data = await list(cluster);
    return {
      ...data,
      clusters: cluster ? data.clusters.filter((c) => c.id === cluster) : data.clusters,
      clusterFilter: { ids, value: cluster ?? null },
    };
  });
}
