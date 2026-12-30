import { isIPv4 } from "node:net";
import { formText } from "~/lib/form";
import { getClusterClients } from "~/lib/k8s/clients.server";
import { KMC_LABEL_ROLE, KMC_ROLE_ROUTER } from "~/lib/k8s/constants";
import {
  getClusterCustomObject,
  isAlreadyExistsError,
  isForbiddenError,
  isNotFoundError,
  kmcManagedLabels,
  KMC_API,
  KMC_API_GROUP,
  KMC_API_VERSION,
  listNamespacedCustomObjects,
  PLURAL_FLOATING_IPS,
  PLURAL_IP_ADDRESSES,
  PLURAL_VM_DNS_BINDINGS,
  type FloatingIpCr,
  type IpAddressCr,
  type VmDnsBindingCr,
} from "~/lib/k8s/networking-cr.server";
import type { VmDetail } from "~/lib/types";

type Guest = Pick<VmDetail, "cluster" | "namespace" | "name" | "uid" | "labels">;
type TargetRef = VmDnsBindingCr["spec"]["targetRef"];
const resource = {
  group: KMC_API_GROUP,
  version: KMC_API_VERSION,
  plural: PLURAL_VM_DNS_BINDINGS,
};

function supportsVmDns(vm: Guest): vm is Guest & { uid: string } {
  return !!vm.uid && vm.labels[KMC_LABEL_ROLE] !== KMC_ROLE_ROUTER;
}

async function dnsZones(cluster: string) {
  try {
    const config = await getClusterClients(cluster).core.readNamespacedConfigMap({
      namespace: "kmc-system",
      name: "kmc-vm-dns",
    });
    return (config.data?.zones ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  } catch (err) {
    if (isNotFoundError(err) || isForbiddenError(err)) return [];
    throw err;
  }
}

function inDnsZone(name: string, zones: string[]) {
  return zones.some((zone) => zone.includes(".") && name.endsWith(`.${zone}`));
}

export function dnsHostname(input: string, zones?: string[]) {
  const name = input.trim().toLowerCase().replace(/\.$/, "");
  const labels = name.split(".");
  if (
    name.length > 253 ||
    labels.length < 2 ||
    labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  ) {
    throw new Error("Enter a full hostname without a wildcard, port or URL.");
  }
  if (zones && !inDnsZone(name, zones)) {
    throw new Error(`Choose a hostname under ${zones.join(", ")}.`);
  }
  return name;
}

type BoundClaim = IpAddressCr & { metadata: { name: string }; spec: { address: string } };

function boundClaim(
  ip: IpAddressCr,
  kind: string,
  name: string,
  uid?: string,
): ip is BoundClaim {
  const ref = ip.spec?.claimRef;
  const owner = ip.metadata?.ownerReferences?.find((o) => o.controller);
  return (
    !!uid &&
    !!ip.metadata?.name &&
    !ip.metadata.deletionTimestamp &&
    ip.status?.phase === "Bound" &&
    ip.status.observedGeneration === ip.metadata.generation &&
    !!ip.spec?.address &&
    isIPv4(ip.spec.address) &&
    ref?.kind === kind &&
    ref.name === name &&
    (!ref.uid || ref.uid === uid) &&
    (!ref.namespace || ref.namespace === ip.metadata.namespace) &&
    owner?.kind === kind &&
    owner.name === name &&
    owner.uid === uid
  );
}

// Mirror controller eligibility for the picker. Resolve the selection again on
// submit so the form cannot supply an arbitrary address or a stale association.
export function dnsTargets(vm: Guest, ips: IpAddressCr[], floats: FloatingIpCr[]) {
  const targets: { value: string; label: string; ref: TargetRef }[] = [];
  const claims = ips.filter(
    (ip): ip is BoundClaim =>
      ip.metadata?.namespace === vm.namespace &&
      boundClaim(ip, "VirtualMachine", vm.name, vm.uid),
  );
  for (const ip of claims) {
    const name = ip.metadata.name;
    const address = ip.spec.address;
    targets.push({
      value: `IPAddress/${name}/${address}`,
      label: `${address} · ${ip.spec.poolRef?.name ?? "Allocated IPv4"}`,
      ref: { kind: "IPAddress", name },
    });
  }
  for (const fip of floats) {
    const { metadata, spec, status } = fip;
    if (
      !metadata?.name ||
      metadata.namespace !== vm.namespace ||
      metadata.deletionTimestamp ||
      status?.phase !== "Associated" ||
      status.observedGeneration !== metadata.generation ||
      !status.address ||
      !spec?.privateAddress ||
      !spec.vpcRef?.name ||
      (spec.targetVM && spec.targetVM.name !== vm.name)
    )
      continue;
    const name = metadata.name;
    const privateClaim = claims.some(
      (ip) =>
        ip.spec.address === spec.privateAddress &&
        ip.spec.poolRef?.kind === "VPC" &&
        ip.spec.poolRef.name === spec.vpcRef?.name,
    );
    const publicClaim = ips.some(
      (ip) =>
        ip.metadata?.namespace === vm.namespace &&
        ip.spec?.address === status.address &&
        boundClaim(ip, "FloatingIP", name, metadata.uid),
    );
    if (!privateClaim || !publicClaim) continue;
    targets.push({
      value: `FloatingIP/${name}/${status.address}`,
      label: `${status.address} · Floating IP`,
      ref: { kind: "FloatingIP", name },
    });
  }
  return targets;
}

async function loadTargets(vm: Guest, floats?: Promise<FloatingIpCr[]>) {
  const [claims, fips] = await Promise.all([
    listNamespacedCustomObjects<IpAddressCr>(
      vm.cluster,
      vm.namespace,
      PLURAL_IP_ADDRESSES,
    ),
    floats ??
      listNamespacedCustomObjects<FloatingIpCr>(
        vm.cluster,
        vm.namespace,
        PLURAL_FLOATING_IPS,
      ),
  ]);
  return dnsTargets(vm, claims, fips);
}

function matchesVM(vm: Guest, binding: VmDnsBindingCr) {
  const ref = binding.spec.vmRef;
  return ref.namespace === vm.namespace && ref.name === vm.name && ref.uid === vm.uid;
}

// Use the same short labels on both tabs, even for records from older controllers.
function dnsStatusLabel(phase: string | undefined, name: string, zones: string[]) {
  switch (phase) {
    case "Pending":
      return "Waiting for IP";
    case "Submitted":
      return "Publishing";
    case "Observed":
      return "Configured";
    case "Conflict":
      return "Name in use";
    case "Error":
      return inDnsZone(name, zones) ? "Update failed" : "Unsupported domain";
    default:
      return "Pending";
  }
}

async function listVmBindings(vm: Guest, zones: string[]) {
  const list = (await getClusterClients(vm.cluster).custom.listClusterCustomObject(
    resource,
  )) as { items: VmDnsBindingCr[] };
  return list.items
    .filter((b) => !b.metadata.deletionTimestamp && matchesVM(vm, b))
    .map(({ metadata, spec, status }) => {
      const current =
        status?.observedGeneration === metadata.generation ? status : undefined;
      return {
        hostname: metadata.name,
        uid: metadata.uid,
        target: spec.targetRef,
        address: current?.address,
        status: dnsStatusLabel(current?.phase, metadata.name, zones),
        configured: current?.phase === "Observed" && !!current.address,
      };
    });
}

export type VmDnsBinding = Awaited<ReturnType<typeof listVmBindings>>[number];

// Overview only needs the bindings. Avoid fetching the IP and floating IP
// inventories used by the Networking tab's target picker.
export async function loadVmDnsConnections(vm: Guest) {
  if (!supportsVmDns(vm)) return null;
  try {
    const zones = await dnsZones(vm.cluster);
    if (!zones.length) return null;
    const bindings = await listVmBindings(vm, zones);
    return { vmUid: vm.uid, bindings };
  } catch {
    // Optional DNS permissions must not prevent access to other addresses.
    return null;
  }
}

export async function loadVmDns(vm: Guest, floats?: Promise<FloatingIpCr[]>) {
  if (!supportsVmDns(vm)) return null;
  try {
    const zones = await dnsZones(vm.cluster);
    if (!zones.length) return null;
    const [bindings, targets] = await Promise.all([
      listVmBindings(vm, zones),
      loadTargets(vm, floats),
    ]);
    return { zones, bindings, targets, vmUid: vm.uid };
  } catch {
    return { error: "Couldn’t load DNS names. Try refreshing the page." };
  }
}

export async function changeVmDns(
  vm: Guest,
  intent: "bind-dns" | "change-dns" | "remove-dns",
  form: FormData,
) {
  if (!supportsVmDns(vm) || vm.uid !== formText(form, "vmUid")) {
    throw new Error("The VM changed or is unavailable for DNS. Refresh the page.");
  }
  const { custom } = getClusterClients(vm.cluster);
  const zones = await dnsZones(vm.cluster);
  if (!zones.length) throw new Error("VM DNS is unavailable on this cluster.");
  const name = dnsHostname(
    formText(form, "hostname"),
    intent === "remove-dns" ? undefined : zones,
  );
  let existing: VmDnsBindingCr | undefined;
  if (intent !== "bind-dns") {
    existing = await getClusterCustomObject<VmDnsBindingCr>(
      vm.cluster,
      resource.plural,
      name,
    );
    if (
      !matchesVM(vm, existing) ||
      existing.metadata.uid !== formText(form, "bindingUid")
    ) {
      throw new Error(
        "This DNS binding changed or belongs to another VM. Refresh the page.",
      );
    }
    if (intent === "remove-dns") {
      await custom.deleteClusterCustomObject({
        ...resource,
        name,
        body: { preconditions: { uid: existing.metadata.uid } },
      });
      return;
    }
  }
  const value = formText(form, "target");
  const target = (await loadTargets(vm)).find((option) => option.value === value);
  if (!target)
    throw new Error("Choose an address currently allocated or associated with this VM.");
  if (existing) {
    await custom.replaceClusterCustomObject({
      ...resource,
      name,
      body: { ...existing, spec: { ...existing.spec, targetRef: target.ref } },
    });
    return;
  }
  try {
    await custom.createClusterCustomObject({
      ...resource,
      body: {
        apiVersion: KMC_API,
        kind: "VMDNSBinding",
        metadata: { name, labels: kmcManagedLabels() },
        spec: {
          vmRef: { namespace: vm.namespace, name: vm.name, uid: vm.uid },
          targetRef: target.ref,
        },
      },
    });
  } catch (err) {
    if (isAlreadyExistsError(err))
      throw new Error("This hostname already has a VM binding in this cluster.", {
        cause: err,
      });
    throw err;
  }
}
