import { Select, SimpleGrid, TextInput } from "@mantine/core";
import { useEffect, useState } from "react";
import { useFetcher } from "react-router";
import {
  instanceTypeOptionLabel,
  instanceTypeSelectData,
  preferredInstanceTypeName,
} from "~/instancetypes/options";
import type { ClusterCatalog } from "~/lib/types";
import type { LaunchContext } from "./launch.server";

export function useMachineSettings(
  context: LaunchContext,
  defaultDisk: string,
  defaultInstanceType = preferredInstanceTypeName,
) {
  const { placement } = context;
  const clusters = context.clusters.filter((c) => c.reachable).map((c) => c.id);
  const [cluster, setCluster] = useState(() =>
    placement.cluster
      ? clusters.includes(placement.cluster)
        ? placement.cluster
        : ""
      : (clusters[0] ?? ""),
  );
  const [namespaceChoice, setNamespace] = useState(placement.namespace);
  const [storageChoice, setStorageClass] = useState<string>();
  const [instanceChoice, setInstanceType] = useState("");
  const [diskSize, setDiskSize] = useState(defaultDisk);
  const { load, data } = useFetcher<ClusterCatalog & { cluster: string }>();
  useEffect(() => {
    if (cluster) void load("/api/catalog/" + encodeURIComponent(cluster));
  }, [cluster, load]);
  // Ignore a previous cluster's fetcher data while the next request is pending.
  const catalog = data?.cluster === cluster ? data : undefined;
  const namespaces = catalog?.namespaces.map((n) => n.name) ?? [];
  const namespace = namespaceChoice
    ? namespaces.includes(namespaceChoice)
      ? namespaceChoice
      : ""
    : (namespaces[0] ?? "");
  const storageOptions =
    catalog?.storageClasses.map((sc) => ({
      value: sc.name,
      label: sc.name + (sc.isDefault ? " (default)" : ""),
    })) ?? [];
  const types = catalog?.instanceTypes ?? [];
  const instanceType = instanceChoice || defaultInstanceType(types) || "";
  const instance = types.find((t) => t.name === instanceType);
  const storageClass = storageChoice ?? catalog?.defaultStorageClass ?? "";
  function changeCluster(next: string) {
    setCluster(next);
    setNamespace("");
    setStorageClass(undefined);
    setInstanceType("");
  }
  const issue = !cluster
    ? clusters.length
      ? "Selected region is unavailable. Choose another cluster."
      : "No clusters are reachable. Check cluster access before launching."
    : !catalog
      ? "Loading cluster settings…"
      : !namespace
        ? namespaces.length
          ? "Selected project is unavailable. Choose another namespace."
          : "No VM namespaces are available. Choose another cluster."
        : undefined;
  return {
    clusters,
    cluster,
    changeCluster,
    namespaces,
    namespace,
    setNamespace,
    catalog,
    issue,
    instanceType,
    setInstanceType,
    instanceLabel: instance ? instanceTypeOptionLabel(instance) : undefined,
    storageOptions,
    storageClass,
    setStorageClass,
    diskSize,
    setDiskSize,
    location: cluster ? [cluster, namespace].filter(Boolean).join(" / ") : "Unavailable",
    diskLabel: [diskSize.trim() || "Choose size", storageClass || "Default storage"].join(
      " · ",
    ),
  };
}
type Settings = ReturnType<typeof useMachineSettings>;

export function Placement({
  settings: s,
  onChange,
}: {
  settings: Settings;
  onChange?: (clusterChanged: boolean) => void;
}) {
  return (
    <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
      <Select
        label="Cluster"
        placeholder="Select cluster"
        data={s.clusters}
        required
        allowDeselect={false}
        value={s.cluster || null}
        onChange={(v) => {
          if (v && v !== s.cluster) {
            s.changeCluster(v);
            onChange?.(true);
          }
        }}
      />
      <Select
        label="Namespace"
        placeholder="Select namespace"
        data={s.namespaces}
        required
        searchable
        disabled={!s.catalog}
        allowDeselect={false}
        nothingFoundMessage="No namespaces available for VMs"
        value={s.namespace || null}
        onChange={(v) => {
          if (v && v !== s.namespace) {
            s.setNamespace(v);
            onChange?.(false);
          }
        }}
      />
    </SimpleGrid>
  );
}

export function MachineSize({ settings: s }: { settings: Settings }) {
  return (
    <Select
      label="Instance type"
      placeholder="Choose a size"
      data={instanceTypeSelectData(s.catalog?.instanceTypes ?? [])}
      required
      searchable
      disabled={!s.catalog}
      allowDeselect={false}
      nothingFoundMessage="No instance types match"
      value={s.instanceType || null}
      onChange={(v) => s.setInstanceType(v ?? "")}
    />
  );
}

export function RootDisk({ settings: s }: { settings: Settings }) {
  return (
    <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
      <TextInput
        label="Disk size"
        required
        value={s.diskSize}
        onChange={(event) => s.setDiskSize(event.currentTarget.value)}
        placeholder="100Gi"
      />
      <Select
        label="Storage class"
        data={s.storageOptions}
        placeholder="Cluster default"
        clearable
        value={s.storageClass || null}
        onChange={(v) => s.setStorageClass(v ?? "")}
      />
    </SimpleGrid>
  );
}
