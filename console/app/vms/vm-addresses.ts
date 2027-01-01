import { addressFromIpv4Annotation, firstIpv4 } from "~/lib/ipam/cidr";
import { IPAM_ANNOTATION_POOL } from "~/lib/ipam/constants";
import type { VmDetail, VmNetworkInfo } from "~/lib/types";

type VmAddresses = Pick<
  VmDetail,
  "networks" | "annotations" | "allocatedIpv4" | "ipv4Address"
>;

function matchesPool(net: VmNetworkInfo, pool: string) {
  if (net.vpc) {
    const { namespace, name } = net.vpc;
    return pool === name || pool === `vpc:${namespace}/${name}`;
  }
  return net.ipPool === pool;
}

/** The controller pairs addresses with pools in claim order, not NIC order. */
export function vmNetworkAddresses(vm: VmAddresses) {
  const pools = vm.annotations[IPAM_ANNOTATION_POOL]?.split(",") ?? [];
  const allocations = new Map<string, string>();
  for (const [index, part] of (vm.allocatedIpv4 ?? "").split(",").entries()) {
    const ip = addressFromIpv4Annotation(part);
    if (ip) allocations.set(ip, pools[index]?.trim() ?? "");
  }

  // An address already reported by the guest identifies its own NIC even
  // when the network has no pool label. Keep it in the live list only.
  const remaining = new Set(vm.networks.filter((net) => net.multusNetworkName));
  for (const net of vm.networks) {
    for (const raw of net.ipAddresses ?? []) {
      const ip = addressFromIpv4Annotation(raw);
      if (ip && allocations.delete(ip)) remaining.delete(net);
    }
  }

  const assigned = new Map<VmNetworkInfo, string>();
  for (const [ip, pool] of allocations) {
    const matches = [...remaining].filter((net) => matchesPool(net, pool));
    if (matches.length !== 1) continue;
    assigned.set(matches[0], ip);
    remaining.delete(matches[0]);
    allocations.delete(ip);
  }

  // Older shared bridges can lack an IP pool label. Only infer a match if
  // there is a single remaining attachment and a single allocation.
  if (remaining.size === 1 && allocations.size === 1) {
    const [net] = remaining;
    const [[ip, pool]] = allocations;
    if ((!net.vpc && !net.ipPool) || !pool) {
      assigned.set(net, ip);
      allocations.delete(ip);
    }
  }

  const networks = vm.networks.map((net) => ({
    ...net,
    allocatedIpv4: assigned.get(net),
  }));
  return { networks, unassigned: [...allocations.keys()] };
}

type ConnectionAddress = { address: string; label: string; pod?: boolean };

export function vmConnectionAddresses(
  vm: VmAddresses,
  tailscale?: string,
  hasConfiguredDns = false,
): ConnectionAddress[] {
  const { networks, unassigned } = vmNetworkAddresses(vm);
  const endpoints: ConnectionAddress[] = [];
  function add(address: string | undefined, label: string) {
    if (!address || address === tailscale || endpoints.some((e) => e.address === address))
      return;
    endpoints.push({ address, label });
  }

  const multus = networks.filter((net) => net.multusNetworkName);
  for (const net of multus) {
    const live = firstIpv4(net.ipAddresses);
    const label = net.vpc ? `VPC · ${net.vpc.name}` : net.multusNetworkName;
    add(live ?? net.allocatedIpv4, `${label} · ${live ? "IPv4" : "Allocated IPv4"}`);
  }
  for (const ip of unassigned) add(ip, "Allocated IPv4");
  // The VMI's first IP can also be the launcher pod. Only fall back to it
  // when no guest, allocated, Tailscale or configured DNS endpoint is available.
  if (endpoints.length || tailscale || hasConfiguredDns) return endpoints;
  const pod = networks.find((net) => net.pod);
  const address = firstIpv4(pod?.ipAddresses) ?? vm.ipv4Address;
  if (address && (pod || !networks.length)) {
    return [{ address, label: "Pod IPv4", pod: true }];
  }
  add(address, "VM IPv4");
  return endpoints;
}
