import type { Route } from "./+types/api.caches.$cluster.$namespace.$name.metrics";
import { getCache } from "~/caches/caches.server";
import { getCacheMetrics } from "~/lib/prometheus/cache-metrics.server";
import { parseMetricsRange } from "~/lib/prometheus/vm-metrics.server";

export async function loader({ request, params }: Route.LoaderArgs) {
  // Authorize through the caller's Kubernetes client before using the cluster monitoring identity.
  const cache = await getCache(params);
  return getCacheMetrics(
    cache,
    parseMetricsRange(new URL(request.url).searchParams.get("range")),
  );
}
