import { isValkeyDeployment, type Deployment } from "~/caches/inventory.server";
import { paths, type Read } from "~/fleet/inventory.server";
import { fleetRead, inventoryReader } from "~/fleet/read.server";
import { getClusterClients, listClusterIds } from "~/lib/k8s/clients.server";
import {
  CAPI_VERSION,
  CAPI_VERSION_FALLBACK,
  KMC_BACKEND_LABEL_SELECTOR,
  KMC_HTTP_ROUTE_LABEL_SELECTOR,
  KMC_LABEL_RESOURCE,
  KMC_RESOURCE_DEVBOX,
  VM_ALLOWED_LABEL_SELECTOR,
} from "~/lib/k8s/constants";
import { KMC_API, PLURAL_VM_DNS_BINDINGS } from "~/lib/k8s/networking-cr.server";
import { getImageNamespace } from "~/lib/k8s/image-catalog.server";
import { IPAM_ANNOTATION_IPV4 } from "~/lib/ipam/constants";
import { resourceHref, type SearchResource } from "./search";

// Use the same impersonated, paged reads as Fleet. Search never needs full
// detail loaders, metrics, connection credentials or per-row endpoint lookups.
type Row = {
  metadata: {
    name: string;
    namespace?: string;
    labels?: Record<string, string>;
    annotations?: Record<string, string>;
    ownerReferences?: { kind: string }[];
  };
  spec?: {
    hostnames?: string[];
    address?: string;
    publicAddress?: string;
    privateAddress?: string;
    cidr?: string;
    type?: string;
    template?: Deployment["spec"]["template"];
    vmRef?: { name: string; namespace: string };
    targetVM?: { name: string };
    poolRef?: { name: string; kind: string };
    claimRef?: { name: string; kind: string };
    bucketName?: string;
  };
  status?: {
    address?: string;
    loadBalancer?: { ingress?: { ip?: string; hostname?: string }[] };
  };
};
type Source = {
  path: string;
  service: string;
  kind: string;
  selector?: string;
  regional?: boolean;
  accept?: (r: Row) => boolean | undefined;
  aliases?: (r: Row) => (string | undefined)[];
};

const sources: Source[] = [
  {
    path: paths.VMs,
    service: "/vms",
    kind: "Virtual machine",
    aliases: (r) =>
      r.metadata.annotations?.[IPAM_ANNOTATION_IPV4]
        ?.split(",")
        .map((v) => v.trim().split("/")[0]) ?? [],
  },
  { path: paths.Guests, service: "/clusters", kind: "Kubernetes cluster" },
  { path: paths.Databases, service: "/databases", kind: "PostgreSQL database" },
  { path: paths.Caches, service: "/caches", kind: "Valkey cache" },
  {
    path: paths.Deployments,
    service: "/caches",
    kind: "Valkey cache",
    selector: "app.kubernetes.io/name=valkey",
    accept: isValkeyDeployment,
  },
  {
    path: paths.Buckets,
    service: "/object-storage",
    kind: "Object storage bucket",
    aliases: (r) => [r.spec?.bucketName],
  },
  {
    path: paths.HTTPRoutes,
    service: "/http-routes",
    kind: "HTTP route",
    selector: KMC_HTTP_ROUTE_LABEL_SELECTOR,
    aliases: (r) => r.spec?.hostnames ?? [],
  },
  {
    path: paths.Services,
    service: "/load-balancers",
    kind: "Load balancer",
    selector: KMC_BACKEND_LABEL_SELECTOR,
    accept: (r) => r.spec?.type === "LoadBalancer",
    aliases: (r) =>
      r.status?.loadBalancer?.ingress?.flatMap((i) => [i.ip, i.hostname]) ?? [],
  },
  { path: paths.VPCs, service: "/vpcs", kind: "VPC", aliases: (r) => [r.spec?.cidr] },
  { path: paths.Routers, service: "/routers", kind: "Router" },
  {
    path: paths.Transit,
    service: "/transit-gateways",
    kind: "Transit gateway",
    regional: true,
  },
  {
    path: paths.Floating,
    service: "/floating-ips",
    kind: "Floating IP",
    aliases: (r) => [
      r.status?.address ?? r.spec?.address,
      r.spec?.privateAddress,
      r.spec?.targetVM?.name,
    ],
  },
  {
    path: paths.Forwards,
    service: "/port-forwards",
    kind: "Port forward",
    aliases: (r) => [
      r.spec?.publicAddress,
      r.spec?.privateAddress,
      r.spec?.targetVM?.name,
    ],
  },
  { path: paths.Volumes, service: "/datavolumes", kind: "Data volume" },
  {
    path: "/apis/instancetype.kubevirt.io/v1beta1/virtualmachineclusterinstancetypes",
    service: "/instancetypes",
    kind: "Instance type",
    regional: true,
  },
  {
    path: paths.Namespaces,
    service: "/namespaces",
    kind: "Project",
    selector: VM_ALLOWED_LABEL_SELECTOR,
    regional: true,
  },
];

const dnsPath = "/apis/" + KMC_API + "/" + PLURAL_VM_DNS_BINDINGS;

async function pages(
  read: Read,
  path: string,
  selector: string | undefined,
  consume: (row: Row) => void,
) {
  const params = new URLSearchParams({ limit: "250" });
  if (selector) params.set("labelSelector", selector);
  for (;;) {
    const response = await read(path + "?" + params);
    if (response.status === 404 && path === paths.Guests && !params.has("continue")) {
      path = path.replace(CAPI_VERSION, CAPI_VERSION_FALLBACK);
      continue;
    }
    if (response.status === 404 && !params.has("continue")) return;
    if (!response.ok) throw new Error("Inventory unavailable");
    const body = (await response.json()) as {
      items: Row[];
      metadata?: { continue?: string };
    };
    for (const row of body.items) consume(row);
    const token = body.metadata?.continue;
    if (!token) return;
    params.set("continue", token);
  }
}

export async function searchCluster(cluster: string, read: Read) {
  const imageNamespace = getImageNamespace();
  const items = new Map<string, SearchResource>();
  const extra = new Map<string, string[]>();
  function alias(
    service: string,
    namespace: string | undefined,
    name: string | undefined,
    value?: string,
  ) {
    if (!name || !namespace || !value) return;
    const key = resourceHref({
      cluster,
      namespace,
      name,
      service,
    });
    const list = extra.get(key) ?? [];
    list.push(value);
    extra.set(key, list);
  }
  const jobs = [
    ...sources,
    {
      path:
        "/api/v1/namespaces/" +
        encodeURIComponent(imageNamespace) +
        "/persistentvolumeclaims",
      service: "/images",
      kind: "Image",
      regional: true,
    } as Source,
  ].map((source) =>
    pages(read, source.path, source.selector, (r) => {
      if (source.accept && !source.accept(r)) return;
      const { name, namespace, labels } = r.metadata;
      if (!name || (!source.regional && !namespace)) return;
      const image = source.path === paths.Volumes && namespace === imageNamespace;
      const devBox =
        source.path === paths.VMs && labels?.[KMC_LABEL_RESOURCE] === KMC_RESOURCE_DEVBOX;
      const item: SearchResource = {
        cluster,
        name,
        namespace: source.regional || image ? undefined : namespace,
        service: image ? "/images" : source.service,
        kind: image ? "Image" : devBox ? "Dev Box" : source.kind,
        aliases: (source.aliases?.(r) ?? []).filter(
          (s): s is string => typeof s === "string" && !!s,
        ),
      };
      items.set(resourceHref(item), item);
    }),
  );
  // Resolve references only against independently visible resources.
  jobs.push(
    pages(read, dnsPath, undefined, (r) => {
      const vm = r.spec?.vmRef;
      alias("/vms", vm?.namespace, vm?.name, r.metadata.name);
    }),
    pages(read, paths.Addresses, undefined, (r) => {
      const { claimRef, poolRef, address } = r.spec ?? {};
      if (claimRef?.kind === "VirtualMachine")
        alias("/vms", r.metadata.namespace, claimRef.name, address);
      if (poolRef?.kind === "VPC")
        alias("/vpcs", r.metadata.namespace, poolRef.name, address);
    }),
  );
  const results = await Promise.allSettled(jobs);
  for (const [key, values] of extra) {
    const item = items.get(key);
    if (item) item.aliases = [...new Set([...item.aliases, ...values])];
  }
  return {
    items: [...items.values()],
    partial: results.some((r) => r.status === "rejected"),
  };
}

export async function searchInventory(signal: AbortSignal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(4500)]);
  const results = await Promise.all(
    listClusterIds().map(async (cluster) => {
      try {
        const read = inventoryReader(fleetRead(getClusterClients(cluster).kc), deadline, {
          bytes: 0,
          requests: 0,
        });
        return { cluster, ...(await searchCluster(cluster, read)) };
      } catch {
        return { cluster, items: [], partial: true };
      }
    }),
  );
  return {
    items: results.flatMap((r) => r.items),
    partial: results.filter((r) => r.partial).map((r) => r.cluster),
  };
}
