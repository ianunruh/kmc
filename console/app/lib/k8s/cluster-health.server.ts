import type { ClusterId, ClusterInfo } from "~/lib/types";
import { getClusterClients, listClusterIds, probeReadyz } from "./clients.server";

/** Collapse root+route probes and skip /readyz on rapid navigations. */
const PROBE_CACHE_TTL_MS = 15_000;
const PROBE_CACHE_FAILURE_TTL_MS = 5_000;

type ProbeCacheEntry = {
  expiresAt: number;
  value?: ClusterInfo;
  inflight?: Promise<ClusterInfo>;
};

const probeCache = new Map<ClusterId, ProbeCacheEntry>();

function cloneClusterInfo(info: ClusterInfo): ClusterInfo {
  return { ...info };
}

async function probeClusterUncached(id: ClusterId): Promise<ClusterInfo> {
  try {
    const { kc } = getClusterClients(id);
    const probe = await probeReadyz(kc);
    if (!probe.ok) {
      return {
        id,
        reachable: false,
        error: probe.error || "readyz failed",
        latencyMs: probe.latencyMs,
      };
    }

    return {
      id,
      reachable: true,
      latencyMs: probe.latencyMs,
    };
  } catch (err) {
    return {
      id,
      reachable: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function probeCluster(id: ClusterId): Promise<ClusterInfo> {
  const now = Date.now();
  const hit = probeCache.get(id);
  if (hit?.value && hit.expiresAt > now) {
    return cloneClusterInfo(hit.value);
  }
  if (hit?.inflight) {
    return hit.inflight.then(cloneClusterInfo);
  }

  const inflight = probeClusterUncached(id)
    .then((value) => {
      const ttl = value.reachable ? PROBE_CACHE_TTL_MS : PROBE_CACHE_FAILURE_TTL_MS;
      probeCache.set(id, { expiresAt: Date.now() + ttl, value });
      return value;
    })
    .catch((err) => {
      const value: ClusterInfo = {
        id,
        reachable: false,
        error: err instanceof Error ? err.message : String(err),
      };
      probeCache.set(id, {
        expiresAt: Date.now() + PROBE_CACHE_FAILURE_TTL_MS,
        value,
      });
      return value;
    });

  probeCache.set(id, { expiresAt: 0, inflight });
  return inflight.then(cloneClusterInfo);
}

export async function listClusters(): Promise<ClusterInfo[]> {
  return Promise.all(listClusterIds().map(probeCluster));
}
