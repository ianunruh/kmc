import { formatError } from "~/lib/errors";
import type {
  ClusterId,
  TransitBGPSpeaker,
  TransitGatewayAttachmentInfo,
  TransitGatewayDetail,
  TransitGatewayQoSPathInfo,
  TransitGatewaySummary,
} from "~/lib/types";
import { getRouterBGPView } from "~/vpcs/routers.server";
import { getConfiguredContexts } from "~/lib/k8s/clients.server";
import { getCustomObjectYaml } from "~/lib/k8s/yaml.server";
import { listClusters } from "~/lib/k8s/cluster-health.server";
import {
  getClusterCustomObject,
  isForbiddenError,
  isNotFoundError,
  KMC_API_GROUP,
  KMC_API_VERSION,
  listClusterCustomObjects,
  mapCrConditions,
  PLURAL_TRANSIT_GATEWAYS,
  type TransitGatewayCr,
} from "~/lib/k8s/networking-cr.server";

function readyMessage(cr: TransitGatewayCr): string | undefined {
  const ready = (cr.status?.conditions ?? []).find((c) => c.type === "Ready");
  if (!ready || ready.status === "True") return undefined;
  const msg = ready.message?.trim();
  return msg || undefined;
}

function mapAttachments(cr: TransitGatewayCr): TransitGatewayAttachmentInfo[] {
  const statusByName = new Map(
    (cr.status?.attachments ?? [])
      .filter((a) => a.name?.trim())
      .map((a) => [a.name!.trim(), a]),
  );
  const spec = cr.spec?.attachments ?? [];
  if (spec.length > 0) {
    return spec.map((s) => {
      const st = statusByName.get(s.name);
      return {
        name: s.name,
        routerNamespace: st?.routerNamespace || s.routerRef.namespace || "",
        routerName: st?.routerName || s.routerRef.name || "",
        address: st?.address || s.address,
        prefixLength: st?.prefixLength,
        network: st?.network,
        prefixes: st?.prefixes ?? s.prefixes ?? [],
        ready: st?.ready ?? false,
        message: st?.message,
      };
    });
  }
  return (cr.status?.attachments ?? []).map((st) => ({
    name: st.name ?? "",
    routerNamespace: st.routerNamespace ?? "",
    routerName: st.routerName ?? "",
    address: st.address,
    prefixLength: st.prefixLength,
    network: st.network,
    prefixes: st.prefixes ?? [],
    ready: st.ready ?? false,
    message: st.message,
  }));
}

function mapSummary(cluster: ClusterId, cr: TransitGatewayCr): TransitGatewaySummary {
  const attachments = mapAttachments(cr);
  const qosDelay = cr.spec?.qos?.delay?.trim() || undefined;
  const qosJitter = cr.spec?.qos?.jitter?.trim() || undefined;
  const qosPaths: TransitGatewayQoSPathInfo[] = (cr.spec?.qos?.paths ?? [])
    .map((p) => ({
      attachments: (p.attachments ?? []).map((a) => a.trim()).filter(Boolean),
      delay: p.delay?.trim() || "",
      jitter: p.jitter?.trim() || undefined,
    }))
    .filter((p) => p.attachments.length === 2 && p.delay);
  return {
    cluster,
    name: cr.metadata?.name ?? "unknown",
    phase: cr.status?.phase?.trim() || "Pending",
    cidr: cr.spec?.cidr?.trim() || "",
    vlan: cr.status?.vlan || undefined,
    vlanPool: cr.spec?.vlanPoolRef?.name,
    qosDelay,
    qosJitter,
    qosPaths: qosPaths.length > 0 ? qosPaths : undefined,
    bgp: cr.spec?.bgp
      ? {
          enabled: Boolean(cr.spec.bgp.enabled),
          exportLearned: cr.spec.bgp.exportLearned !== false,
        }
      : undefined,
    attachmentCount: attachments.length,
    readyCount: attachments.filter((a) => a.ready).length,
    age: cr.metadata?.creationTimestamp ?? "",
  };
}

function mapDetail(cluster: ClusterId, cr: TransitGatewayCr): TransitGatewayDetail {
  const attachments = mapAttachments(cr);
  return {
    ...mapSummary(cluster, cr),
    uid: cr.metadata?.uid,
    labels: cr.metadata?.labels ?? {},
    annotations: Object.fromEntries(
      Object.entries(cr.metadata?.annotations ?? {}).filter(
        ([k]) => !k.startsWith("kubectl.kubernetes.io/"),
      ),
    ),
    specVlan: cr.spec?.vlan || undefined,
    bridge: cr.status?.bridge,
    network: cr.status?.network,
    attachments,
    conditions: mapCrConditions(cr.status?.conditions),
    message: readyMessage(cr),
  };
}

export async function listTransitGateways(clusterFilter?: ClusterId): Promise<{
  items: TransitGatewaySummary[];
  clusters: Awaited<ReturnType<typeof listClusters>>;
}> {
  const contexts = clusterFilter ? [clusterFilter] : getConfiguredContexts();
  const clusters = await listClusters();
  const byId = new Map(clusters.map((c) => [c.id, c]));
  const items: TransitGatewaySummary[] = [];

  await Promise.all(
    contexts.map(async (id) => {
      const cluster = byId.get(id);
      if (cluster && !cluster.reachable) return;
      try {
        const crs = await listClusterCustomObjects<TransitGatewayCr>(
          id,
          PLURAL_TRANSIT_GATEWAYS,
        );
        for (const cr of crs) {
          items.push(mapSummary(id, cr));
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
    return a.name.localeCompare(b.name);
  });

  return { items, clusters };
}

export async function getTransitGateway(
  cluster: ClusterId,
  name: string,
): Promise<TransitGatewayDetail> {
  let cr: TransitGatewayCr;
  try {
    cr = await getClusterCustomObject<TransitGatewayCr>(
      cluster,
      PLURAL_TRANSIT_GATEWAYS,
      name,
    );
  } catch (err) {
    if (isNotFoundError(err)) {
      throw new Response("Transit gateway not found", { status: 404 });
    }
    throw new Error(formatError(err), { cause: err });
  }
  return mapDetail(cluster, cr);
}

export async function listTransitGatewayBGPSpeakers(
  cluster: ClusterId,
  tgw: TransitGatewayDetail,
): Promise<TransitBGPSpeaker[]> {
  const prefix = `tgw:${tgw.name}/`;
  const speakers = await Promise.all(
    tgw.attachments.map(async (att): Promise<TransitBGPSpeaker> => {
      const base: TransitBGPSpeaker = {
        attachmentName: att.name,
        cluster,
        namespace: att.routerNamespace,
        name: att.routerName,
        address: att.address,
        ready: att.ready,
        hasBGP: false,
        neighbors: [],
        prefixes: [],
      };
      const ns = att.routerNamespace?.trim();
      const name = att.routerName?.trim();
      if (!ns || !name) {
        return { ...base, missing: true };
      }
      try {
        const view = await getRouterBGPView(cluster, ns, name);
        if (!view) return { ...base, missing: true };
        return {
          ...base,
          namespace: view.namespace,
          name: view.name,
          hasBGP: view.hasBGP,
          asn: view.bgp?.asn,
          routerId: view.bgp?.routerId,
          summary: view.bgp?.summary,
          lastError: view.bgp?.lastError,
          neighbors: (view.bgp?.neighbors ?? []).filter((n) => n.name.startsWith(prefix)),
          prefixes: view.bgp?.prefixes ?? [],
        };
      } catch (err) {
        return { ...base, missing: true, lastError: formatError(err) };
      }
    }),
  );
  speakers.sort((a, b) => a.attachmentName.localeCompare(b.attachmentName));
  return speakers;
}

export async function getTransitGatewayYaml(
  cluster: ClusterId,
  name: string,
): Promise<string> {
  return getCustomObjectYaml({
    cluster,
    group: KMC_API_GROUP,
    version: KMC_API_VERSION,
    plural: PLURAL_TRANSIT_GATEWAYS,
    name,
  });
}
