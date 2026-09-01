import { formatError } from "~/lib/errors";
import type {
  AttachRouterVpcRequest,
  ClusterId,
  CreateRouterRequest,
  DetachRouterVpcRequest,
  FloatingIpAssociation,
  PortForwardAssociation,
  RouterAgentStatus,
  RouterBGPInfo,
  RouterDetail,
  RouterInterfaceInfo,
  RouterLease,
  RouterSummary,
} from "~/lib/types";
import { assertVmNamespaceAllowed } from "~/lib/k8s/catalog.server";
import { getConfiguredContexts } from "~/lib/k8s/clients.server";
import { toResourceYaml } from "~/lib/k8s/yaml.server";
import { DNS1123_LABEL, formatAge } from "~/lib/format";
import {
  KMC_LABEL_ROUTER,
  KMC_LABEL_VPC,
  KMC_MAX_MULTUS_ATTACHMENTS,
} from "~/lib/k8s/constants";
import {
  createNamespacedCustomObject,
  deleteNamespacedCustomObject,
  getNamespacedCustomObject,
  isNotFoundError,
  KMC_API,
  kmcManagedLabels,
  listClusterCustomObjects,
  listNamespacedCustomObjects,
  mapCrConditions,
  PLURAL_FLOATING_IPS,
  PLURAL_IP_ADDRESSES,
  PLURAL_PORT_FORWARDS,
  PLURAL_ROUTER_ATTACHMENTS,
  PLURAL_ROUTERS,
  PLURAL_VPCS,
  replaceNamespacedCustomObject,
  type FloatingIpCr,
  type IpAddressCr,
  type PortForwardCr,
  type RouterApplianceSpec,
  type RouterAttachmentCr,
  type RouterCr,
  type RouterExternalSpec,
  type RouterTailscaleSpec,
  type VpcCr,
} from "~/lib/k8s/networking-cr.server";
import { getPlatformConsolePublicKey } from "~/vms/console-ssh-key.server";

/**
 * User SSH key plus the platform console key (browser Terminal auth).
 * Dedupes exact lines so re-saves stay idempotent.
 */
async function applianceSshPublicKeys(userKey: string): Promise<string[]> {
  const keys: string[] = [];
  const user = userKey.trim();
  if (user) keys.push(user);
  const platform = await getPlatformConsolePublicKey();
  if (platform?.trim() && !keys.includes(platform.trim())) {
    keys.push(platform.trim());
  }
  if (keys.length === 0) {
    throw new Error("At least one SSH public key is required");
  }
  return keys;
}

export function routerPolicyConfigMapName(routerName: string): string {
  return `kmc-router-${routerName}`;
}

export function defaultRouterDomain(vpcName: string): string {
  return `${vpcName}.vpc.local`;
}

function agentStatusFromRouter(r: RouterCr): RouterAgentStatus | undefined {
  const raw = r.status?.agent?.status?.trim();
  if (!raw) return undefined;
  if (
    raw === "Ready" ||
    raw === "Error" ||
    raw === "Pending" ||
    raw === "Unknown" ||
    raw === "Stale"
  ) {
    return raw;
  }
  return "Unknown";
}

function attachmentRouterNamespace(att: RouterAttachmentCr): string {
  return att.spec?.routerRef?.namespace?.trim() || att.metadata?.namespace || "";
}

function attachmentMatchesRouter(
  att: RouterAttachmentCr,
  routerNs: string,
  routerName: string,
): boolean {
  if (att.spec?.routerRef?.name?.trim() !== routerName) return false;
  return attachmentRouterNamespace(att) === routerNs;
}

function vpcRefsFromAttachments(
  routerNs: string,
  attachments: RouterAttachmentCr[],
): Array<{ name: string; namespace?: string }> {
  return attachments.flatMap((att) => {
    const name = att.spec?.vpcRef?.name?.trim();
    if (!name) return [];
    const ns = att.metadata?.namespace?.trim();
    return [{ name, namespace: ns && ns !== routerNs ? ns : undefined }];
  });
}

function mapRouterSummary(
  cluster: ClusterId,
  cr: RouterCr,
  attachments: RouterAttachmentCr[] = [],
): RouterSummary {
  const routerNs = cr.metadata?.namespace ?? "default";
  const routerName = cr.metadata?.name ?? "unknown";
  const matching = attachments.filter((a) =>
    attachmentMatchesRouter(a, routerNs, routerName),
  );
  const statusIfaces = cr.status?.interfaces;
  const ifaces =
    statusIfaces && statusIfaces.length > 0
      ? statusIfaces
      : matching.map((a) => ({
          vpc: a.spec?.vpcRef?.name,
          namespace: a.metadata?.namespace,
        }));
  const vpcs = ifaces.flatMap((i) => {
    const name = i.vpc?.trim();
    if (!name) return [];
    const ns = i.namespace?.trim();
    return [{ name, namespace: ns && ns !== routerNs ? ns : undefined }];
  });
  return {
    cluster,
    namespace: routerNs,
    name: cr.metadata?.name ?? "unknown",
    vpcNames: vpcs.map((v) => v.name),
    vpcs,
    transitGateways: (cr.status?.transit ?? [])
      .map((t) => t.gateway?.trim())
      .filter((v): v is string => Boolean(v)),
    hasExternal: Boolean(
      cr.status?.external?.multusNetwork?.trim() ||
      cr.spec?.external?.multusNetwork?.trim(),
    ),
    hasTailscale: Boolean(cr.spec?.tailscale?.authKeySecretRef?.name?.trim()),
    hasBGP: Boolean(cr.spec?.bgp?.asn),
    agentStatus: agentStatusFromRouter(cr),
    agentHeartbeatAt: cr.status?.agent?.heartbeatAt,
    age: cr.metadata?.creationTimestamp ? formatAge(cr.metadata.creationTimestamp) : "—",
  };
}

function mapInterfaces(
  cr: RouterCr,
  attachments: RouterAttachmentCr[] = [],
): RouterInterfaceInfo[] {
  const statusIfaces = cr.status?.interfaces ?? [];
  if (statusIfaces.length > 0) {
    return statusIfaces.map((i) => ({
      vpc: i.vpc ?? "",
      namespace: i.namespace,
      cidr: i.cidr ?? "",
      gateway: i.gateway ?? "",
      domain: i.domain ?? (i.vpc ? defaultRouterDomain(i.vpc) : ""),
      mac: i.mac,
    }));
  }
  const routerNs = cr.metadata?.namespace ?? "";
  const routerName = cr.metadata?.name ?? "";
  return attachments
    .filter((a) => attachmentMatchesRouter(a, routerNs, routerName))
    .map((a) => {
      const vpc = a.spec?.vpcRef?.name ?? "";
      return {
        vpc,
        namespace: a.metadata?.namespace,
        cidr: a.status?.cidr ?? "",
        gateway: a.spec?.gateway ?? a.status?.gateway ?? "",
        domain: a.status?.domain ?? (vpc ? defaultRouterDomain(vpc) : ""),
        mac: a.status?.mac,
      };
    });
}

async function listRouterAttachments(
  cluster: ClusterId,
  namespace?: string,
): Promise<RouterAttachmentCr[]> {
  if (namespace) {
    return listNamespacedCustomObjects<RouterAttachmentCr>(
      cluster,
      namespace,
      PLURAL_ROUTER_ATTACHMENTS,
    );
  }
  return listClusterCustomObjects<RouterAttachmentCr>(cluster, PLURAL_ROUTER_ATTACHMENTS);
}

function routerAttachmentBody(input: {
  name: string;
  namespace: string;
  routerName: string;
  routerNamespace: string;
  routerUid?: string;
  vpcName: string;
  gateway?: string;
}): RouterAttachmentCr {
  const sameNs = input.namespace === input.routerNamespace;
  return {
    apiVersion: KMC_API,
    kind: "RouterAttachment",
    metadata: {
      name: input.name,
      namespace: input.namespace,
      labels: kmcManagedLabels({
        [KMC_LABEL_ROUTER]: input.routerName,
        [KMC_LABEL_VPC]: input.vpcName,
      }),
      ...(sameNs && input.routerUid
        ? {
            ownerReferences: [
              {
                apiVersion: KMC_API,
                kind: "Router",
                name: input.routerName,
                uid: input.routerUid,
                controller: true,
              },
            ],
          }
        : {}),
    },
    spec: {
      routerRef: {
        name: input.routerName,
        ...(sameNs ? {} : { namespace: input.routerNamespace }),
      },
      vpcRef: { name: input.vpcName },
      ...(input.gateway?.trim() ? { gateway: input.gateway.trim() } : {}),
    },
  };
}

function mapFloatingFromCr(cr: FloatingIpCr): FloatingIpAssociation {
  const publicAddr = cr.status?.address?.trim() || cr.spec?.address?.trim() || "";
  const privateAddr = cr.spec?.privateAddress?.trim() || undefined;
  return {
    id: cr.metadata?.name ?? publicAddr,
    public: publicAddr,
    prefix: cr.status?.prefixLength ?? 32,
    private: privateAddr,
    targetVm: cr.spec?.targetVM?.name,
    state: privateAddr ? "associated" : "held",
  };
}

function mapPortForwardFromCr(cr: PortForwardCr): PortForwardAssociation {
  const protocol = (cr.spec?.protocol ?? "TCP").toUpperCase() === "UDP" ? "udp" : "tcp";
  return {
    id: cr.metadata?.name ?? "",
    public: cr.spec?.publicAddress?.trim() ?? "",
    publicPort: cr.spec?.publicPort ?? 0,
    private: cr.spec?.privateAddress?.trim() ?? "",
    privatePort: cr.spec?.privatePort ?? 0,
    protocol,
    targetVm: cr.spec?.targetVM?.name,
    vpc: cr.spec?.vpcRef?.name,
  };
}

async function loadVpcCr(
  cluster: ClusterId,
  namespace: string,
  name: string,
): Promise<VpcCr> {
  try {
    return await getNamespacedCustomObject<VpcCr>(cluster, namespace, PLURAL_VPCS, name);
  } catch (err) {
    if (isNotFoundError(err)) {
      throw new Error(`VPC ${namespace}/${name} not found`);
    }
    throw new Error(formatError(err), { cause: err });
  }
}

export async function listRouters(clusterFilter?: string): Promise<{
  items: RouterSummary[];
  clusters: Array<{ id: string; reachable: boolean; error?: string }>;
}> {
  const contexts = getConfiguredContexts();
  const wanted = clusterFilter?.trim()
    ? contexts.filter((c) => c === clusterFilter.trim())
    : contexts;

  const clusters: Array<{ id: string; reachable: boolean; error?: string }> = wanted.map(
    (id) => ({ id, reachable: true }),
  );
  const items: RouterSummary[] = [];

  await Promise.all(
    wanted.map(async (clusterId) => {
      const cluster = clusters.find((c) => c.id === clusterId);
      try {
        const [crs, attachments] = await Promise.all([
          listClusterCustomObjects<RouterCr>(clusterId, PLURAL_ROUTERS),
          listRouterAttachments(clusterId).catch(() => [] as RouterAttachmentCr[]),
        ]);
        for (const cr of crs) {
          items.push(mapRouterSummary(clusterId, cr, attachments));
        }
      } catch (err) {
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

/** Router CR + BGP status only (no leases/FIPs). Null when the Router is missing. */
export async function getRouterBGPView(
  cluster: ClusterId,
  namespace: string,
  name: string,
): Promise<{
  cluster: ClusterId;
  namespace: string;
  name: string;
  hasBGP: boolean;
  bgp?: RouterBGPInfo;
} | null> {
  let cr: RouterCr;
  try {
    cr = await getNamespacedCustomObject<RouterCr>(
      cluster,
      namespace,
      PLURAL_ROUTERS,
      name,
    );
  } catch (err) {
    if (isNotFoundError(err)) return null;
    throw new Error(formatError(err), { cause: err });
  }
  return {
    cluster,
    namespace: cr.metadata?.namespace ?? namespace,
    name: cr.metadata?.name ?? name,
    hasBGP: Boolean(cr.spec?.bgp?.asn),
    bgp: mapRouterBGP(cr),
  };
}

export async function getRouter(
  cluster: ClusterId,
  namespace: string,
  name: string,
): Promise<RouterDetail> {
  let cr: RouterCr;
  try {
    cr = await getNamespacedCustomObject<RouterCr>(
      cluster,
      namespace,
      PLURAL_ROUTERS,
      name,
    );
  } catch (err) {
    if (isNotFoundError(err)) {
      throw new Response("Router not found", { status: 404 });
    }
    throw new Error(formatError(err), { cause: err });
  }

  const attachments = await listRouterAttachments(cluster).catch(
    () => [] as RouterAttachmentCr[],
  );
  const summary = mapRouterSummary(cluster, cr, attachments);
  const interfaces = mapInterfaces(cr, attachments);
  const attached = new Set(interfaces.map((i) => i.vpc).filter(Boolean));

  const [ipAddrs, fips, pfs] = await Promise.all([
    listNamespacedCustomObjects<IpAddressCr>(
      cluster,
      namespace,
      PLURAL_IP_ADDRESSES,
    ).catch(() => [] as IpAddressCr[]),
    listNamespacedCustomObjects<FloatingIpCr>(
      cluster,
      namespace,
      PLURAL_FLOATING_IPS,
    ).catch(() => [] as FloatingIpCr[]),
    listNamespacedCustomObjects<PortForwardCr>(
      cluster,
      namespace,
      PLURAL_PORT_FORWARDS,
    ).catch(() => [] as PortForwardCr[]),
  ]);

  const leases: RouterLease[] = [];
  for (const ip of ipAddrs) {
    if (ip.spec?.poolRef?.kind !== "VPC") continue;
    const vpc = ip.spec.poolRef.name?.trim() ?? "";
    if (!attached.has(vpc)) continue;
    const mac = ip.spec.interface?.mac?.trim();
    if (!mac) continue;
    if (ip.spec.claimRef?.kind === "Router") continue;
    const hostname =
      ip.spec.interface?.hostname?.trim() ||
      (ip.spec.claimRef?.kind === "VirtualMachine" ? ip.spec.claimRef.name : undefined) ||
      "host";
    leases.push({
      vpc,
      mac: mac.toLowerCase(),
      ip: ip.spec.address?.trim() ?? "",
      hostname,
      vm: ip.spec.claimRef?.kind === "VirtualMachine" ? ip.spec.claimRef.name : undefined,
    });
  }

  const floatingIps = fips
    .filter((f) => {
      const vpc = f.spec?.vpcRef?.name;
      if (!vpc || !attached.has(vpc)) return false;
      if (f.spec?.routerRef?.name && f.spec.routerRef.name !== name) return false;
      return true;
    })
    .map(mapFloatingFromCr);

  const portForwards = pfs
    .filter((pf) => {
      const vpc = pf.spec?.vpcRef?.name;
      if (!vpc || !attached.has(vpc)) return false;
      if (pf.spec?.routerRef?.name && pf.spec.routerRef.name !== name) {
        return false;
      }
      return true;
    })
    .map(mapPortForwardFromCr);

  const agent = cr.status?.agent;
  return {
    ...summary,
    uid: cr.metadata?.uid,
    labels: cr.metadata?.labels ?? {},
    annotations: Object.fromEntries(
      Object.entries(cr.metadata?.annotations ?? {}).filter(
        ([k]) => !k.startsWith("kubectl.kubernetes.io/"),
      ),
    ),
    policyConfigMap: cr.status?.policyConfigMap || routerPolicyConfigMapName(name),
    interfaces,
    transit: (cr.status?.transit ?? []).flatMap((t) => {
      const gateway = t.gateway?.trim();
      if (!gateway) return [];
      return [
        {
          gateway,
          network: t.network,
          address: t.address,
          mac: t.mac,
          peers: (t.peers ?? []).flatMap((p) => {
            const name = p.name?.trim() || p.address?.trim();
            if (!name) return [];
            return [
              {
                name: p.name?.trim() || name,
                routerNamespace: p.routerNamespace,
                routerName: p.routerName,
                address: p.address,
                rttMs: p.rttMs,
                loss: p.loss,
                reachable: p.reachable,
                checkedAt: p.checkedAt,
              },
            ];
          }),
        },
      ];
    }),
    external: cr.status?.external?.multusNetwork
      ? {
          multusNetwork: cr.status.external.multusNetwork,
          primaryCidr: cr.status.external.primaryCidr,
          gateway: cr.status.external.gateway,
          snat: cr.status.external.snat,
        }
      : cr.spec?.external?.multusNetwork
        ? {
            multusNetwork: cr.spec.external.multusNetwork,
            primaryCidr: undefined,
            gateway: undefined,
            snat: cr.spec.external.snat !== false,
          }
        : undefined,
    tailscale: mapRouterTailscale(cr),
    bgp: mapRouterBGP(cr),
    leases,
    floatingIps,
    portForwards,
    agentStatus: agentStatusFromRouter(cr),
    agentObservedGeneration: agent?.observedGeneration,
    agentLastError: agent?.lastError,
    agentAppliedAt: agent?.appliedAt,
    agentHeartbeatAt: agent?.heartbeatAt,
    agentVersion: agent?.version,
    vmName: cr.status?.vmName || name,
    vmStatus: cr.status?.vmStatus,
    vmReady: cr.status?.vmReady,
    vmMissing: cr.status?.vmMissing,
    conditions: mapCrConditions(cr.status?.conditions),
    appliance: cr.spec?.appliance?.image?.name
      ? {
          imageNamespace: cr.spec.appliance.image.namespace || "vm-images",
          imageName: cr.spec.appliance.image.name,
          diskSize: cr.spec.appliance.diskSize || "10Gi",
          storageClass: cr.spec.appliance.storageClass,
          instanceType: cr.spec.appliance.instanceType,
          cpuCores: cr.spec.appliance.cpuCores,
          memory: cr.spec.appliance.memory,
        }
      : undefined,
  };
}

export async function getRouterYaml(
  cluster: ClusterId,
  namespace: string,
  name: string,
): Promise<string> {
  const obj = await getNamespacedCustomObject(cluster, namespace, PLURAL_ROUTERS, name);
  return toResourceYaml(obj);
}

/**
 * Create a Router CR — controller owns appliance, policy, gateway claims.
 */
export async function createRouter(input: CreateRouterRequest): Promise<RouterSummary> {
  if (!input.cluster?.trim()) throw new Error("cluster is required");
  if (!input.namespace?.trim()) throw new Error("namespace is required");
  if (!input.name?.trim()) throw new Error("name is required");
  if (!DNS1123_LABEL.test(input.name.trim()) || input.name.trim().length > 63) {
    throw new Error(
      "name must be a DNS-1123 label (lowercase alphanumeric and hyphens, ≤63 chars)",
    );
  }
  if (!input.sshPublicKey?.trim()) throw new Error("sshPublicKey is required");
  if (!input.diskSize?.trim()) throw new Error("diskSize is required");
  if (!input.image?.name?.trim()) throw new Error("image is required");
  if (!input.instanceType && !(input.cpuCores && input.memory)) {
    throw new Error("Provide instanceType or both cpuCores and memory");
  }

  const vpcNames = [
    ...new Set((input.vpcNames ?? []).map((n) => n.trim()).filter(Boolean)),
  ];
  if (vpcNames.length === 0) {
    throw new Error("Select at least one VPC to attach");
  }
  if (
    vpcNames.length + (input.externalMultusNetwork?.trim() ? 1 : 0) >
    KMC_MAX_MULTUS_ATTACHMENTS
  ) {
    throw new Error(
      `At most ${KMC_MAX_MULTUS_ATTACHMENTS} Multus attachments (VPCs + optional external)`,
    );
  }

  await assertVmNamespaceAllowed(input.cluster, input.namespace);

  for (const vpcName of vpcNames) {
    const vpc = await loadVpcCr(input.cluster, input.namespace, vpcName);
    if (!vpc.spec?.cidr?.trim()) {
      throw new Error(
        `VPC ${vpcName} requires private IPAM (CIDR) before attaching a router`,
      );
    }
    const existingRouter = vpc.status?.routerRef?.name?.trim();
    if (existingRouter) {
      throw new Error(`VPC ${vpcName} is already attached to router ${existingRouter}`);
    }
  }

  const external: RouterExternalSpec | undefined = input.externalMultusNetwork?.trim()
    ? {
        multusNetwork: input.externalMultusNetwork.trim(),
        snat: true,
      }
    : undefined;

  const body: RouterCr = {
    apiVersion: KMC_API,
    kind: "Router",
    metadata: {
      name: input.name.trim(),
      namespace: input.namespace.trim(),
      labels: kmcManagedLabels(),
    },
    spec: {
      ...(external ? { external } : {}),
      appliance: {
        image: {
          kind: "pvc",
          namespace: input.image.namespace.trim() || "vm-images",
          name: input.image.name.trim(),
        },
        ...(input.instanceType?.trim()
          ? { instanceType: input.instanceType.trim() }
          : {
              cpuCores: input.cpuCores,
              memory: input.memory?.trim(),
            }),
        diskSize: input.diskSize.trim(),
        ...(input.storageClass?.trim()
          ? { storageClass: input.storageClass.trim() }
          : {}),
        // User key + platform console key (browser Terminal uses the latter).
        sshPublicKeys: await applianceSshPublicKeys(input.sshPublicKey),
        runStrategy: input.start === false ? "Halted" : "Always",
      },
    },
  };

  try {
    const created = await createNamespacedCustomObject<RouterCr>(
      input.cluster,
      input.namespace,
      PLURAL_ROUTERS,
      body,
    );
    const routerName = created.metadata?.name ?? input.name.trim();
    const routerNs = created.metadata?.namespace ?? input.namespace.trim();
    const routerUid = created.metadata?.uid;
    const attachments: RouterAttachmentCr[] = [];
    for (const vpcName of vpcNames) {
      const att = await createNamespacedCustomObject<RouterAttachmentCr>(
        input.cluster,
        routerNs,
        PLURAL_ROUTER_ATTACHMENTS,
        routerAttachmentBody({
          name: vpcName,
          namespace: routerNs,
          routerName,
          routerNamespace: routerNs,
          routerUid,
          vpcName,
        }),
      );
      attachments.push(att);
    }
    return mapRouterSummary(input.cluster, created, attachments);
  } catch (err) {
    throw new Error(formatError(err), { cause: err });
  }
}

export async function deleteRouter(
  cluster: ClusterId,
  namespace: string,
  name: string,
): Promise<void> {
  await deleteNamespacedCustomObject(cluster, namespace, PLURAL_ROUTERS, name);
}

function stringList(raw?: string[]): string[] | undefined {
  if (!raw) return undefined;
  const out = raw.map((s) => String(s).trim()).filter(Boolean);
  return out;
}

function mapRouterBGP(cr: RouterCr): RouterDetail["bgp"] {
  const spec = cr.spec?.bgp;
  const st = cr.status?.bgp;
  if (!spec?.asn && !st?.asn && !st?.routerId && !st?.summary) {
    return undefined;
  }
  return {
    enabled: Boolean(spec?.asn),
    asn: spec?.asn ?? st?.asn,
    routerId: spec?.routerId ?? st?.routerId,
    bfd: spec?.bfd,
    importPrefixes: spec?.import?.prefixes,
    maxPrefix: spec?.import?.maxPrefix,
    summary: st?.summary,
    neighbors: (st?.neighbors ?? []).flatMap((n) => {
      const name = n.name?.trim();
      if (!name) return [];
      return [
        {
          name,
          state: n.state,
          peerAddress: n.peerAddress,
          prefixesReceived: n.prefixesReceived,
          prefixesAdvertised: n.prefixesAdvertised,
          advertised: stringList(n.advertised),
          received: stringList(n.received),
        },
      ];
    }),
    prefixes: (st?.prefixes ?? []).flatMap((p) => {
      const cidr = p.cidr?.trim();
      if (!cidr) return [];
      return [{ cidr, nextHops: p.nextHops, path: p.path }];
    }),
    lastError: st?.lastError,
  };
}

function mapRouterTailscale(cr: RouterCr): RouterDetail["tailscale"] {
  const spec = cr.spec?.tailscale;
  const st = cr.status?.tailscale;
  if (!spec?.authKeySecretRef?.name?.trim() && !st?.backendState && !st?.tailnetIPv4) {
    return undefined;
  }
  return {
    enabled: Boolean(spec?.authKeySecretRef?.name?.trim()),
    secretName: spec?.authKeySecretRef?.name,
    secretKey: spec?.authKeySecretRef?.key,
    hostname: spec?.hostname,
    extraRoutes: spec?.extraRoutes,
    advertiseVpcCIDRs: spec?.advertiseVpcCIDRs,
    backendState: st?.backendState,
    tailnetIPv4: st?.tailnetIPv4,
    dnsName: st?.dnsName,
    advertisedRoutes: st?.advertisedRoutes,
    approvedRoutes: st?.approvedRoutes,
    online: st?.online,
    needsApproval: st?.needsApproval,
    lastError: st?.lastError,
  };
}

export type SetRouterExternalRequest = {
  cluster: ClusterId;
  namespace: string;
  routerName: string;
  publicMultusNetwork: string;
  /** Kept for UI compatibility; appliance SSH is owned by the controller. */
  sshPublicKey?: string;
};

export async function setRouterExternalGateway(
  input: SetRouterExternalRequest,
): Promise<void> {
  const publicNet = input.publicMultusNetwork.trim();
  if (!publicNet) throw new Error("public Multus network is required");

  let existing: RouterCr;
  try {
    existing = await getNamespacedCustomObject<RouterCr>(
      input.cluster,
      input.namespace,
      PLURAL_ROUTERS,
      input.routerName,
    );
  } catch (err) {
    if (isNotFoundError(err)) {
      throw new Error(`Router ${input.namespace}/${input.routerName} not found`);
    }
    throw err;
  }

  const attachments = await listRouterAttachments(input.cluster, input.namespace);
  const vpcCount = attachments.filter((a) =>
    attachmentMatchesRouter(a, input.namespace, input.routerName),
  ).length;
  if (vpcCount + 1 > KMC_MAX_MULTUS_ATTACHMENTS) {
    throw new Error(
      `Cannot add external gateway: would exceed ${KMC_MAX_MULTUS_ATTACHMENTS} Multus attachments`,
    );
  }

  const next: RouterCr = {
    ...existing,
    spec: {
      ...existing.spec,
      appliance: existing.spec?.appliance,
      external: {
        multusNetwork: publicNet,
        snat: true,
      },
    },
  };

  await replaceNamespacedCustomObject(
    input.cluster,
    input.namespace,
    PLURAL_ROUTERS,
    input.routerName,
    next,
  );
}

const IPV4_CIDR = /^(?:\d{1,3}\.){3}\d{1,3}\/(?:[1-9]|[12]\d|3[0-2])$/;

export type SetRouterTailscaleRequest = {
  cluster: ClusterId;
  namespace: string;
  routerName: string;
  secretName: string;
  secretKey: string;
  hostname?: string;
  extraRoutes?: string[];
};

export async function setRouterTailscale(
  input: SetRouterTailscaleRequest,
): Promise<void> {
  const secretName = input.secretName.trim();
  const secretKey = input.secretKey.trim() || "TS_AUTHKEY";
  if (!secretName) throw new Error("auth key Secret name is required");
  const hostname = input.hostname?.trim() || undefined;
  if (hostname && (!DNS1123_LABEL.test(hostname) || hostname.length > 63)) {
    throw new Error("hostname must be a DNS-1123 label (≤63 chars)");
  }
  const extraRoutes = [
    ...new Set((input.extraRoutes ?? []).map((r) => r.trim()).filter(Boolean)),
  ];
  for (const cidr of extraRoutes) {
    if (!IPV4_CIDR.test(cidr)) {
      throw new Error(`invalid extra IPv4 CIDR ${cidr}`);
    }
    if (cidr.endsWith("/0")) {
      throw new Error("extra routes cannot be 0.0.0.0/0 (exit node is not v1)");
    }
  }

  let existing: RouterCr;
  try {
    existing = await getNamespacedCustomObject<RouterCr>(
      input.cluster,
      input.namespace,
      PLURAL_ROUTERS,
      input.routerName,
    );
  } catch (err) {
    if (isNotFoundError(err)) {
      throw new Error(`Router ${input.namespace}/${input.routerName} not found`);
    }
    throw err;
  }

  const hasExternal = Boolean(
    existing.spec?.external?.multusNetwork?.trim() ||
    existing.status?.external?.multusNetwork?.trim(),
  );
  if (!hasExternal) {
    throw new Error(
      "Tailscale subnet routing requires an external gateway (the appliance has no default route otherwise)",
    );
  }

  const tailscale: RouterTailscaleSpec = {
    authKeySecretRef: { name: secretName, key: secretKey },
    ...(hostname ? { hostname } : {}),
    ...(extraRoutes.length > 0 ? { extraRoutes } : {}),
  };

  const next: RouterCr = {
    ...existing,
    spec: {
      ...existing.spec,
      appliance: existing.spec?.appliance,
      tailscale,
    },
  };

  await replaceNamespacedCustomObject(
    input.cluster,
    input.namespace,
    PLURAL_ROUTERS,
    input.routerName,
    next,
  );
}

export async function clearRouterTailscale(
  cluster: ClusterId,
  namespace: string,
  routerName: string,
): Promise<void> {
  let existing: RouterCr;
  try {
    existing = await getNamespacedCustomObject<RouterCr>(
      cluster,
      namespace,
      PLURAL_ROUTERS,
      routerName,
    );
  } catch (err) {
    if (isNotFoundError(err)) {
      throw new Error(`Router ${namespace}/${routerName} not found`);
    }
    throw err;
  }

  const next: RouterCr = {
    ...existing,
    spec: {
      ...existing.spec,
      appliance: existing.spec?.appliance,
      tailscale: null,
    },
  };

  await replaceNamespacedCustomObject(
    cluster,
    namespace,
    PLURAL_ROUTERS,
    routerName,
    next,
  );
}

/**
 * Patch appliance sizing/image/SSH keys on the Router CR and set
 * kmc.ianunruh.com/recreate-appliance so the controller tears down the
 * VirtualMachine + cloud-init Secret and rebuilds (fresh agent token).
 * Console does not delete KubeVirt/CDI objects.
 */
export type RecreateRouterVmRequest = {
  cluster: ClusterId;
  namespace: string;
  routerName: string;
  sshPublicKey: string;
  diskSize: string;
  storageClass?: string;
  image: { kind: "pvc"; namespace: string; name: string };
  instanceType?: string;
  cpuCores?: number;
  memory?: string;
};

/** Annotation the Router controller watches for full appliance rebuild. */
export const ROUTER_ANNOTATION_RECREATE_APPLIANCE = "kmc.ianunruh.com/recreate-appliance";

export async function recreateRouterVm(input: RecreateRouterVmRequest): Promise<void> {
  const namespace = input.namespace.trim();
  const name = input.routerName.trim();
  if (!input.sshPublicKey?.trim()) throw new Error("sshPublicKey is required");
  if (!input.diskSize?.trim()) throw new Error("diskSize is required");
  if (!input.image?.name?.trim()) throw new Error("image is required");
  if (!input.instanceType && !(input.cpuCores && input.memory)) {
    throw new Error("Provide instanceType or both cpuCores and memory");
  }

  let existing: RouterCr;
  try {
    existing = await getNamespacedCustomObject<RouterCr>(
      input.cluster,
      namespace,
      PLURAL_ROUTERS,
      name,
    );
  } catch (err) {
    if (isNotFoundError(err)) {
      throw new Error(`Router ${namespace}/${name} not found`);
    }
    throw err;
  }

  const sshPublicKeys = await applianceSshPublicKeys(input.sshPublicKey);
  const prevAppliance = existing.spec?.appliance;
  const nextAppliance: RouterApplianceSpec = {
    image: {
      kind: "pvc",
      namespace: input.image.namespace.trim() || "vm-images",
      name: input.image.name.trim(),
    },
    diskSize: input.diskSize.trim(),
    sshPublicKeys,
    runStrategy: prevAppliance?.runStrategy ?? "Always",
    ...(input.storageClass?.trim() ? { storageClass: input.storageClass.trim() } : {}),
    ...(input.instanceType?.trim()
      ? { instanceType: input.instanceType.trim() }
      : {
          cpuCores: input.cpuCores,
          memory: input.memory?.trim(),
        }),
  };

  const recreateNonce = new Date().toISOString();
  const next: RouterCr = {
    ...existing,
    metadata: {
      ...existing.metadata,
      annotations: {
        ...(existing.metadata?.annotations ?? {}),
        [ROUTER_ANNOTATION_RECREATE_APPLIANCE]: recreateNonce,
      },
    },
    spec: {
      ...existing.spec,
      appliance: nextAppliance,
    },
  };

  await replaceNamespacedCustomObject(
    input.cluster,
    namespace,
    PLURAL_ROUTERS,
    name,
    next,
  );
}

export async function attachRouterVpc(
  input: AttachRouterVpcRequest,
): Promise<{ restarted: boolean }> {
  const vpcName = input.vpcName.trim();
  if (!vpcName) throw new Error("vpcName is required");

  const vpc = await loadVpcCr(input.cluster, input.namespace, vpcName);
  if (!vpc.spec?.cidr?.trim()) {
    throw new Error(
      `VPC ${vpcName} requires private IPAM (CIDR) before attaching a router`,
    );
  }
  const existingRouter = vpc.status?.routerRef?.name?.trim();
  if (existingRouter && existingRouter !== input.routerName) {
    throw new Error(`VPC ${vpcName} is already attached to router ${existingRouter}`);
  }

  let router: RouterCr;
  try {
    router = await getNamespacedCustomObject<RouterCr>(
      input.cluster,
      input.namespace,
      PLURAL_ROUTERS,
      input.routerName,
    );
  } catch (err) {
    if (isNotFoundError(err)) {
      throw new Error(`Router ${input.namespace}/${input.routerName} not found`);
    }
    throw err;
  }

  const attachments = await listRouterAttachments(input.cluster, input.namespace);
  const matching = attachments.filter((a) =>
    attachmentMatchesRouter(a, input.namespace, input.routerName),
  );
  if (matching.some((a) => a.spec?.vpcRef?.name === vpcName)) {
    return { restarted: false };
  }

  const hasExternal = Boolean(router.spec?.external?.multusNetwork?.trim());
  if (matching.length + (hasExternal ? 1 : 0) + 1 > KMC_MAX_MULTUS_ATTACHMENTS) {
    throw new Error(
      `Cannot attach VPC: would exceed ${KMC_MAX_MULTUS_ATTACHMENTS} Multus attachments`,
    );
  }

  const newCidr = vpc.spec.cidr.trim();
  for (const a of matching) {
    const otherName = a.spec?.vpcRef?.name?.trim();
    if (!otherName) continue;
    try {
      const other = await loadVpcCr(input.cluster, input.namespace, otherName);
      if (other.spec?.cidr?.trim() === newCidr) {
        throw new Error(
          `CIDR ${newCidr} already used by VPC ${otherName} on this router`,
        );
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes("already used")) throw err;
    }
  }

  await createNamespacedCustomObject<RouterAttachmentCr>(
    input.cluster,
    input.namespace,
    PLURAL_ROUTER_ATTACHMENTS,
    routerAttachmentBody({
      name: vpcName,
      namespace: input.namespace,
      routerName: input.routerName,
      routerNamespace: input.namespace,
      routerUid: router.metadata?.uid,
      vpcName,
    }),
  );
  // Controller may require appliance restart; LiveUpdate handles many cases.
  return { restarted: false };
}

export async function detachRouterVpc(
  input: DetachRouterVpcRequest,
): Promise<{ restarted: boolean }> {
  const vpcName = input.vpcName.trim();
  if (!vpcName) throw new Error("vpcName is required");

  try {
    await getNamespacedCustomObject<RouterCr>(
      input.cluster,
      input.namespace,
      PLURAL_ROUTERS,
      input.routerName,
    );
  } catch (err) {
    if (isNotFoundError(err)) {
      throw new Error(`Router ${input.namespace}/${input.routerName} not found`);
    }
    throw err;
  }

  const attachments = await listRouterAttachments(input.cluster, input.namespace);
  const matching = attachments.filter((a) =>
    attachmentMatchesRouter(a, input.namespace, input.routerName),
  );
  const target = matching.find((a) => a.spec?.vpcRef?.name === vpcName);
  if (!target?.metadata?.name) {
    throw new Error(`VPC ${vpcName} is not attached to this router`);
  }

  if (!input.force) {
    const [ipAddrs, fips] = await Promise.all([
      listNamespacedCustomObjects<IpAddressCr>(
        input.cluster,
        input.namespace,
        PLURAL_IP_ADDRESSES,
      ),
      listNamespacedCustomObjects<FloatingIpCr>(
        input.cluster,
        input.namespace,
        PLURAL_FLOATING_IPS,
      ),
    ]);
    const guestLeases = ipAddrs.filter(
      (ip) =>
        ip.spec?.poolRef?.kind === "VPC" &&
        ip.spec.poolRef.name === vpcName &&
        ip.spec.claimRef?.kind === "VirtualMachine" &&
        ip.spec.interface?.mac,
    );
    const activeFips = fips.filter(
      (f) => f.spec?.vpcRef?.name === vpcName && f.spec.privateAddress?.trim(),
    );
    if (guestLeases.length > 0 || activeFips.length > 0) {
      throw new Error(
        `VPC ${vpcName} still has ${guestLeases.length} guest lease(s) and ${activeFips.length} associated floating IP(s). Force detach to continue.`,
      );
    }
  }

  await deleteNamespacedCustomObject(
    input.cluster,
    input.namespace,
    PLURAL_ROUTER_ATTACHMENTS,
    target.metadata.name,
  );
  return { restarted: false };
}

export async function listRoutersForVpcAttach(
  cluster: ClusterId,
  namespace: string,
  vpcName: string,
): Promise<
  Array<{
    name: string;
    vpcNames: string[];
    hasExternal: boolean;
    agentStatus?: string;
    multusCount: number;
  }>
> {
  const vpc = await loadVpcCr(cluster, namespace, vpcName);
  if (vpc.status?.routerRef?.name?.trim()) return [];
  const vpcCidr = vpc.spec?.cidr?.trim();
  if (!vpcCidr) return [];

  const [routers, attachments] = await Promise.all([
    listNamespacedCustomObjects<RouterCr>(cluster, namespace, PLURAL_ROUTERS),
    listRouterAttachments(cluster, namespace),
  ]);
  const out: Array<{
    name: string;
    vpcNames: string[];
    hasExternal: boolean;
    agentStatus?: string;
    multusCount: number;
  }> = [];

  for (const r of routers) {
    const name = r.metadata?.name ?? "";
    if (!name) continue;
    const matching = attachments.filter((a) =>
      attachmentMatchesRouter(a, namespace, name),
    );
    const vpcs = vpcRefsFromAttachments(namespace, matching);
    if (vpcs.some((v) => v.name === vpcName)) continue;

    const hasExternal = Boolean(r.spec?.external?.multusNetwork?.trim());
    const multusCount = vpcs.length + (hasExternal ? 1 : 0);
    if (multusCount + 1 > KMC_MAX_MULTUS_ATTACHMENTS) continue;

    // Check CIDR overlap via VPC specs
    let overlap = false;
    for (const v of vpcs) {
      try {
        const other = await loadVpcCr(cluster, v.namespace ?? namespace, v.name);
        if (other.spec?.cidr?.trim() === vpcCidr) {
          overlap = true;
          break;
        }
      } catch {
        /* ignore missing */
      }
    }
    if (overlap) continue;

    out.push({
      name,
      vpcNames: vpcs.map((v) => v.name),
      hasExternal,
      agentStatus: agentStatusFromRouter(r),
      multusCount,
    });
  }

  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

export async function listRouterAttachableVpcs(
  cluster: ClusterId,
  namespace: string,
): Promise<
  Array<{
    name: string;
    cidr?: string;
    gateway?: string;
    attachedRouter?: string;
  }>
> {
  const items = await listNamespacedCustomObjects<VpcCr>(cluster, namespace, PLURAL_VPCS);
  const out = items.map((vpc) => ({
    name: vpc.metadata?.name ?? "",
    cidr: vpc.spec?.cidr,
    gateway: vpc.spec?.gateway,
    attachedRouter: vpc.status?.routerRef?.name?.trim() || undefined,
  }));
  return out.filter((v) => v.name).sort((a, b) => a.name.localeCompare(b.name));
}
