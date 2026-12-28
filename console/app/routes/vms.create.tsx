import {
  ActionIcon,
  Alert,
  Button,
  Divider,
  Group,
  NumberInput,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Text,
  TextInput,
} from "@mantine/core";
import { useForm } from "@mantine/form";
import { IconPlus, IconTrash } from "@tabler/icons-react";
import { useEffect, useMemo } from "react";
import { redirect, useFetcher, useSearchParams, useSubmit } from "react-router";
import type { Route } from "./+types/vms.create";
import { pageTitle } from "~/lib/brand";
import { formText } from "~/lib/form";
import { notifyActionError } from "~/lib/action-feedback";

import { logServerError } from "~/lib/errors";
import {
  expandVmLaunchNames,
  MAX_VM_LAUNCH_COUNT,
  validateDns1123Label,
  vmPath,
  vmsListPath,
} from "~/lib/format";
import { getImagePreference } from "~/lib/k8s/catalog.server";
import { KMC_MAX_EXTRA_DISKS } from "~/lib/k8s/constants";
import { loadLaunchContext, resolveLaunchKey } from "~/launch/launch.server";
import { LaunchPage, MachineName } from "~/launch/launch-page";
import { Placement, MachineSize, RootDisk, useMachineSettings } from "~/launch/settings";
import { useLaunchKey } from "~/launch/ssh-access";
import { createVm } from "~/vms/vms.server";

import type {
  CreateVmDiskSourceMode,
  CreateVmExtraDisk,
  CreateVmRequest,
  NetworkInfo,
} from "~/lib/types";
import { tracedLoader } from "~/lib/request-traces.server";

const MAX_NETWORK_ATTACHMENTS = 8;

export function meta(_args: Route.MetaArgs) {
  return [{ title: pageTitle("Launch VM") }];
}

export const loader = tracedLoader(async ({ request }: Route.LoaderArgs) => {
  const url = new URL(request.url);
  return {
    ...(await loadLaunchContext(request)),
    prefill: {
      diskSource:
        url.searchParams.get("diskSource") === "existingDataVolume"
          ? ("existingDataVolume" as const)
          : ("image" as const),
      /** Golden image as `namespace/name` or bare name (image NS). */
      image: url.searchParams.get("image")?.trim() || "",
      existingDataVolume:
        url.searchParams.get("existingDataVolume")?.trim() ||
        url.searchParams.get("existingDataVolumeName")?.trim() ||
        "",
    },
  };
});

export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();

  const cluster = formText(form, "cluster").trim();
  const namespace = formText(form, "namespace").trim();
  const name = formText(form, "name").trim();
  const countRaw = formText(form, "count", "1").trim();
  const count = Number(countRaw);
  const sizeMode = formText(form, "sizeMode", "manual");
  const instanceType = formText(form, "instanceType").trim() || undefined;
  const cpuCoresRaw = formText(form, "cpuCores").trim();
  const memory = formText(form, "memory").trim() || undefined;
  const diskSourceRaw = formText(form, "diskSource", "image").trim();
  const diskSource: CreateVmDiskSourceMode =
    diskSourceRaw === "existingDataVolume" ? "existingDataVolume" : "image";
  const diskSize = formText(form, "diskSize").trim();
  const storageClass = formText(form, "storageClass").trim() || undefined;
  const imageValue = formText(form, "image").trim();
  const existingDataVolume = formText(form, "existingDataVolume").trim();
  const networksRaw = formText(form, "networks").trim();
  const multusNetworks = networksRaw
    ? networksRaw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  /** Multus + pod dual-home (default on); form sends "false" to opt out. */
  const includePodNetwork = form.get("includePodNetwork") !== "false";
  const start = form.get("start") !== "false";
  const installGuestAgent = form.get("installGuestAgent") !== "false";

  if (!cluster) return { error: "Cluster is required" };
  if (!namespace) return { error: "Namespace is required" };

  const expanded = expandVmLaunchNames(name, count);
  if ("error" in expanded) return { error: expanded.error };
  const { names } = expanded;

  if (names.length > 1 && diskSource === "existingDataVolume") {
    return {
      error:
        "Launching multiple VMs requires a new disk from image — an existing DataVolume can only back one VM",
    };
  }

  const ssh = await resolveLaunchKey(form, false);
  if ("error" in ssh) return { error: ssh.error };

  const basePayload: Omit<CreateVmRequest, "name"> = {
    cluster,
    namespace,
    sshPublicKey: ssh.key,
    start,
    installGuestAgent,
    diskSource,
  };

  if (diskSource === "existingDataVolume") {
    if (!existingDataVolume) return { error: "DataVolume is required" };
    const dvErr = validateDns1123Label(existingDataVolume);
    if (dvErr) return { error: `DataVolume: ${dvErr}` };
    basePayload.existingDataVolumeName = existingDataVolume;
  } else {
    if (!diskSize) return { error: "Disk size is required" };
    if (!imageValue) return { error: "Image is required" };
    const [imageNamespace, imageName] = imageValue.includes("/")
      ? (imageValue.split("/") as [string, string])
      : ["vm-images", imageValue];
    // Preference comes from the golden image PVC label, not a form field.
    const preference = await getImagePreference(cluster, imageNamespace, imageName);
    basePayload.diskSize = diskSize;
    basePayload.storageClass = storageClass;
    basePayload.image = { kind: "pvc", namespace: imageNamespace, name: imageName };
    basePayload.preference = preference;
  }

  if (sizeMode === "instancetype" && !instanceType)
    return { error: "Choose an instance type in Resources." };
  if (sizeMode === "instancetype" && instanceType) {
    basePayload.instanceType = instanceType;
  } else {
    const cpuCores = Number(cpuCoresRaw || 1);
    if (!Number.isInteger(cpuCores) || cpuCores < 1) {
      return { error: "CPU cores must be a positive number" };
    }
    if (!memory) return { error: "Memory is required" };
    basePayload.cpuCores = cpuCores;
    basePayload.memory = memory;
  }

  if (multusNetworks.length > 0) {
    const unique = new Set(multusNetworks);
    if (unique.size !== multusNetworks.length) {
      return { error: "Each Multus network can only be attached once" };
    }
    if (multusNetworks.length > MAX_NETWORK_ATTACHMENTS) {
      return {
        error: `At most ${MAX_NETWORK_ATTACHMENTS} Multus network attachments are supported`,
      };
    }
    basePayload.networks = multusNetworks.map((multusNetworkName) => ({
      multusNetworkName,
    }));
    // Default dual-home; only send false when the user opts out.
    basePayload.includePodNetwork = includePodNetwork;
  }

  // Optional secondary blank disks (JSON array from the form).
  const extraDisksRaw = formText(form, "extraDisks").trim();
  if (extraDisksRaw) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(extraDisksRaw);
    } catch {
      return { error: "Invalid extraDisks payload" };
    }
    if (!Array.isArray(parsed)) {
      return { error: "extraDisks must be an array" };
    }
    if (parsed.length > KMC_MAX_EXTRA_DISKS) {
      return {
        error: `At most ${KMC_MAX_EXTRA_DISKS} secondary disks are supported`,
      };
    }
    const extraDisks: CreateVmExtraDisk[] = [];
    const usedNames = new Set<string>();
    for (let i = 0; i < parsed.length; i++) {
      const row = parsed[i] as { name?: string; size?: string; storageClass?: string };
      const size = String(row?.size ?? "").trim();
      if (!size) return { error: `Additional disk ${i + 1}: size is required` };
      const name = String(row?.name ?? "").trim();
      if (name) {
        const nameErr = validateDns1123Label(name);
        if (nameErr) return { error: `Additional disk ${i + 1}: ${nameErr}` };
        if (name === "root" || name === "cloudinit") {
          return { error: `Additional disk ${i + 1}: name "${name}" is reserved` };
        }
        if (usedNames.has(name)) {
          return { error: `Duplicate additional disk name "${name}"` };
        }
        usedNames.add(name);
      }
      const storageClass = String(row?.storageClass ?? "").trim() || undefined;
      extraDisks.push({
        source: "blank",
        size,
        ...(name ? { name } : {}),
        ...(storageClass ? { storageClass } : {}),
      });
    }
    if (extraDisks.length > 0) {
      basePayload.extraDisks = extraDisks;
    }
  }

  const created: string[] = [];
  try {
    for (const vmName of names) {
      await createVm({ ...basePayload, name: vmName });
      created.push(vmName);
    }
  } catch (err) {
    const failedName = names[created.length] ?? name;
    const detail = logServerError("vm.create", err, {
      cluster,
      namespace,
      name: failedName,
      count: names.length,
      created,
    });
    if (created.length > 0) {
      return {
        error: `Created ${created.join(", ")} then failed on ${failedName}: ${detail}`,
      };
    }
    return { error: detail };
  }

  if (names.length === 1) {
    return redirect(
      vmPath({
        cluster,
        namespace,
        name: names[0]!,
      }),
    );
  }
  return redirect(vmsListPath({ cluster, namespace }));
}

type NetworksFetcherData = {
  cluster: string;
  namespace: string;
  networks: NetworkInfo[];
};
type DataVolumesFetcherData = {
  cluster: string;
  namespace: string;
  dataVolumes: Array<{
    name: string;
    phase: string;
    size?: string;
    retainedFromVm?: string;
  }>;
};

export default function CreateVmPage({ loaderData, actionData }: Route.ComponentProps) {
  const { prefill } = loaderData;
  const settings = useMachineSettings(loaderData, "100Gi");
  const { catalog, cluster, namespace, storageOptions, storageClass, diskSize } =
    settings;
  const access = useLaunchKey(loaderData.access);
  const submit = useSubmit();
  const [searchParams] = useSearchParams();
  const networksFetcher = useFetcher<NetworksFetcherData>();
  const dataVolumesFetcher = useFetcher<DataVolumesFetcherData>();
  const form = useForm({
    initialValues: {
      name: loaderData.suggestedName,
      count: 1,
      sizeMode: "instancetype" as "manual" | "instancetype",
      cpuCores: 2,
      memory: "4Gi",
      diskSource: prefill.diskSource as CreateVmDiskSourceMode,
      image: prefill.image,
      existingDataVolume: prefill.existingDataVolume,
      /** Multus NAD names in attachment order; empty = pod network only */
      networks: null as string[] | null,
      /**
       * Dual-home Multus + pod/masquerade (pod first). Enables browser Terminal
       * via KubeVirt port-forward. Opt out for Multus-only guests.
       */
      includePodNetwork: true,
      /**
       * Optional secondary blank disks (scsi, hotpluggable).
       * Each row: optional name, size, optional storageClass.
       */
      extraDisks: [] as Array<{
        name: string;
        size: string;
        storageClass: string;
      }>,
      start: true,
      /** Install qemu-guest-agent via cloud-init (soft reboot / guest OS info). */
      installGuestAgent: true,
    },
    validate: {
      name: (v, values) => {
        const expanded = expandVmLaunchNames(v, values.count);
        if ("error" in expanded) return expanded.error;
        return null;
      },
      count: (v, values) => {
        if (!Number.isInteger(v) || v < 1) return "At least 1";
        if (v > MAX_VM_LAUNCH_COUNT) return `Max ${MAX_VM_LAUNCH_COUNT}`;
        if (v > 1 && values.diskSource === "existingDataVolume") {
          return "Count must be 1 when reusing an existing DataVolume";
        }
        return null;
      },
    },
  });

  const existing = form.values.diskSource === "existingDataVolume";
  const manual = catalog?.hasInstanceTypes === false || form.values.sizeMode === "manual";
  const networkData = networksFetcher.data;
  const volumeData = dataVolumesFetcher.data;
  const availableNetworks =
    networkData?.cluster === cluster && networkData.namespace === namespace
      ? networkData.networks
      : undefined;
  const volumes =
    volumeData?.cluster === cluster && volumeData.namespace === namespace
      ? volumeData.dataVolumes
      : undefined;
  const autoNetwork =
    availableNetworks?.find((n) => n.name === "bridge-external") ??
    availableNetworks?.[0];
  const networks = form.values.networks ?? (autoNetwork ? [autoNetwork.name] : []);
  const selectedImage = form.values.image
    ? catalog?.images.find(
        (img) =>
          img.name === form.values.image ||
          img.namespace + "/" + img.name === form.values.image,
      )
    : catalog?.images[0];
  const image = selectedImage ? selectedImage.namespace + "/" + selectedImage.name : "";
  const volume =
    volumes?.find((v) => v.name === form.values.existingDataVolume)?.name ?? "";
  const selectedNetworks = networks.filter(Boolean);
  const networkLabelParts = [...selectedNetworks];
  if (!selectedNetworks.length || form.values.includePodNetwork)
    networkLabelParts.push("Pod network");
  const blocker =
    settings.issue ??
    (!availableNetworks
      ? "Checking network options…"
      : existing && !volumes
        ? "Loading available disks…"
        : existing && !volume
          ? "Choose an existing disk."
          : !existing && !image
            ? "Choose a boot image or an existing disk."
            : !existing && !diskSize.trim()
              ? "Enter a disk size in Resources."
              : manual && (!form.values.memory.trim() || !form.values.cpuCores)
                ? "Check CPU and memory in Resources."
                : form.values.extraDisks.some((d) => !d.size.trim())
                  ? "Set a size for each additional disk in Customize."
                  : undefined);
  const onSubmit = form.onSubmit((values) => {
    const data: Record<string, string> = {
      cluster,
      namespace,
      name: values.name,
      count: String(values.count),
      sizeMode: manual ? "manual" : "instancetype",
      instanceType: manual ? "" : settings.instanceType,
      cpuCores: String(values.cpuCores),
      memory: values.memory,
      diskSource: values.diskSource,
      networks: selectedNetworks.join(","),
      includePodNetwork: values.includePodNetwork ? "true" : "false",
      ...access.fields,
      start: values.start ? "true" : "false",
      installGuestAgent: values.installGuestAgent ? "true" : "false",
    };
    if (values.diskSource === "existingDataVolume") {
      data.existingDataVolume = volume;
    } else {
      data.diskSize = diskSize;
      data.storageClass = storageClass;
      data.image = image;
    }
    if (values.extraDisks.length > 0) {
      data.extraDisks = JSON.stringify(
        values.extraDisks.map((d) => ({
          name: d.name.trim() || undefined,
          size: d.size.trim(),
          storageClass: d.storageClass.trim() || undefined,
        })),
      );
    }
    void submit(data, { method: "post" });
  });

  // Honor deep-link query params if the user navigates with them after mount.
  useEffect(() => {
    const ds = searchParams.get("diskSource");
    const dv =
      searchParams.get("existingDataVolume") ??
      searchParams.get("existingDataVolumeName");
    const image = searchParams.get("image")?.trim();
    if (ds === "existingDataVolume") {
      form.setFieldValue("count", 1);
      form.setFieldValue("diskSource", "existingDataVolume");
    }
    if (dv?.trim()) {
      form.setFieldValue("existingDataVolume", dv.trim());
    }
    if (image) {
      form.setFieldValue("diskSource", "image");
      form.setFieldValue("image", image);
    }
    // oxlint-disable-next-line react/exhaustive-deps
  }, [searchParams]);

  useEffect(() => {
    if (!cluster || !namespace) {
      return;
    }
    void networksFetcher.load(
      `/api/networks/${cluster}?namespace=${encodeURIComponent(namespace)}`,
    );
    // oxlint-disable-next-line react/exhaustive-deps
  }, [cluster, namespace]);

  useEffect(() => {
    if (form.values.diskSource !== "existingDataVolume" || !cluster || !namespace) {
      return;
    }
    void dataVolumesFetcher.load(
      `/api/datavolumes/${cluster}?namespace=${encodeURIComponent(namespace)}`,
    );
    // oxlint-disable-next-line react/exhaustive-deps
  }, [cluster, namespace, form.values.diskSource]);

  useEffect(() => {
    if (actionData && "error" in actionData && actionData.error) {
      notifyActionError("Launch failed", actionData.error);
    }
  }, [actionData]);

  const imageOptions = useMemo(
    () =>
      (catalog?.images ?? []).map((img) => {
        const bits = [img.name];
        if (img.capacity) bits.push(img.capacity);
        if (img.preference) bits.push(`pref: ${img.preference}`);
        return {
          value: `${img.namespace}/${img.name}`,
          label: bits.length > 1 ? `${bits[0]} (${bits.slice(1).join(" · ")})` : bits[0]!,
        };
      }),
    [catalog],
  );
  const dataVolumeOptions = useMemo(() => {
    const items = volumes ?? [];
    return items.map((dv) => {
      const bits = [dv.name];
      if (dv.size) bits.push(dv.size);
      if (dv.retainedFromVm) bits.push(`retained from ${dv.retainedFromVm}`);
      return {
        value: dv.name,
        label: bits.length > 1 ? `${bits[0]} (${bits.slice(1).join(" · ")})` : bits[0]!,
      };
    });
  }, [volumes]);

  const networkLabel = (n: NetworkInfo) => {
    const vlanPart = n.vlan != null ? `vlan ${n.vlan}` : null;
    const kindPart = n.kind === "vpc" ? "VPC" : null;
    if (n.ipPool) {
      const { cidr, free, total } = n.ipPool;
      const bits = [
        n.name,
        kindPart,
        vlanPart,
        `IPAM ${free}/${total} free · ${cidr}`,
      ].filter(Boolean);
      return bits.join(" · ");
    }
    const bits = [n.name, kindPart, vlanPart].filter(Boolean);
    return bits.join(" · ");
  };

  const selectedNetworkInfos = networks
    .map((name) => availableNetworks?.find((n) => n.name === name))
    .filter((n): n is NetworkInfo => !!n);

  const launchNamePreview = useMemo(() => {
    const expanded = expandVmLaunchNames(form.values.name, form.values.count);
    if ("error" in expanded) return null;
    return expanded.names;
  }, [form.values.name, form.values.count]);

  const setNetworkAt = (index: number, value: string) => {
    const next = [...networks];
    next[index] = value;
    form.setFieldValue("networks", next);
  };

  const removeNetworkAt = (index: number) => {
    form.setFieldValue(
      "networks",
      networks.filter((_, i) => i !== index),
    );
  };

  const addNetwork = () => {
    if (networks.length >= MAX_NETWORK_ATTACHMENTS) return;
    const used = new Set(networks);
    const next = availableNetworks?.find((n) => !used.has(n.name));
    form.setFieldValue("networks", [...networks, next?.name ?? ""]);
  };

  const optionsForSlot = (index: number) => {
    const current = networks[index] ?? "";
    const usedElsewhere = new Set(networks.filter((_, i) => i !== index && networks[i]));
    return (availableNetworks ?? [])
      .filter((n) => n.name === current || !usedElsewhere.has(n.name))
      .map((n) => ({ value: n.name, label: networkLabel(n) }));
  };

  const plural = form.values.count > 1;
  const extraCount = form.values.extraDisks.length;
  return (
    <LaunchPage
      maxWidth="78rem"
      title={plural ? "Launch virtual machines" : "Launch virtual machine"}
      description="Start with an image or reuse a disk from another VM."
      onSubmit={onSubmit}
      submitLabel={plural ? "Launch " + form.values.count + " VMs" : "Launch VM"}
      access={access}
      error={actionData?.error}
      blocker={blocker}
      after={
        form.values.start
          ? form.values.includePodNetwork || !selectedNetworks.length
            ? "Open Terminal from the VM page once SSH is ready."
            : "Use your selected network to reach the VM. Browser Terminal requires the pod network."
          : "Start the VM from its overview when you’re ready."
      }
      summary={[
        ["Placement", settings.location],
        [
          existing ? "Existing disk" : "Image",
          existing
            ? volume || "Choose a disk"
            : (selectedImage?.name ?? "Choose an image"),
        ],
        [
          "Compute",
          manual
            ? form.values.cpuCores + " cores · " + form.values.memory
            : (settings.instanceLabel ?? "Pending"),
        ],
        ...(!existing ? [["Root disk", settings.diskLabel] as [string, string]] : []),
        ...(extraCount
          ? [
              [
                "Data disks",
                form.values.extraDisks.map((d) => d.size || "Set size").join(" + "),
              ] as [string, string],
            ]
          : []),
        ["Network", availableNetworks ? networkLabelParts.join(" + ") : "Pending"],
        [
          "Guest agent",
          form.values.installGuestAgent ? "Install on boot" : "Skip installation",
        ],
        ["Startup", form.values.start ? "Start automatically" : "Leave stopped"],
      ]}
      resources={
        <>
          {manual ? (
            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
              <NumberInput
                label="CPU cores"
                required
                min={1}
                max={64}
                allowDecimal={false}
                {...form.getInputProps("cpuCores")}
              />
              <TextInput
                label="Memory"
                required
                placeholder="4Gi"
                {...form.getInputProps("memory")}
              />
            </SimpleGrid>
          ) : (
            <MachineSize settings={settings} />
          )}
          {!existing && <RootDisk settings={settings} />}
          {catalog?.hasInstanceTypes && (
            <Switch
              label="Specify CPU and memory manually"
              checked={manual}
              onChange={(e) =>
                form.setFieldValue(
                  "sizeMode",
                  e.currentTarget.checked ? "manual" : "instancetype",
                )
              }
            />
          )}
        </>
      }
      customizeDescription="VM count, additional disks, networking, and startup"
      customize={
        <>
          <NumberInput
            label="Number of VMs"
            disabled={existing}
            description={`1–${MAX_VM_LAUNCH_COUNT} identical VMs`}
            min={1}
            max={MAX_VM_LAUNCH_COUNT}
            clampBehavior="strict"
            allowDecimal={false}
            required
            value={form.values.count}
            error={form.errors.count}
            onChange={(v) => {
              const n = typeof v === "number" ? v : Number(v);
              form.setFieldValue(
                "count",
                Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1,
              );
            }}
          />

          {launchNamePreview && launchNamePreview.length > 1 ? (
            <Text size="xs" c="dimmed">
              Will create{" "}
              <Text span ff="monospace" c="gray.4">
                {launchNamePreview.length <= 8
                  ? launchNamePreview.join(", ")
                  : `${launchNamePreview.slice(0, 6).join(", ")} … ${launchNamePreview[launchNamePreview.length - 1]}`}
              </Text>
            </Text>
          ) : null}

          <Divider />
          <Stack gap="sm">
            <Text fw={600} size="sm">
              Additional disks
            </Text>
            {form.values.extraDisks.length === 0 ? (
              <Text size="sm" c="dimmed">
                You can also attach more disks later in Storage.
              </Text>
            ) : (
              <Stack gap="sm">
                {form.values.extraDisks.map((disk, index) => (
                  <SimpleGrid
                    key={index}
                    cols={{ base: 1, sm: 4 }}
                    spacing="sm"
                    style={{ alignItems: "end" }}
                  >
                    <TextInput
                      label={index === 0 ? "Name" : undefined}
                      placeholder={`disk-${index + 1}`}
                      description={index === 0 ? "Optional" : undefined}
                      value={disk.name}
                      onChange={(e) => {
                        const next = [...form.values.extraDisks];
                        next[index] = {
                          ...next[index]!,
                          name: e.currentTarget.value,
                        };
                        form.setFieldValue("extraDisks", next);
                      }}
                    />
                    <TextInput
                      label={index === 0 ? "Size" : undefined}
                      placeholder="10Gi"
                      required
                      value={disk.size}
                      onChange={(e) => {
                        const next = [...form.values.extraDisks];
                        next[index] = {
                          ...next[index]!,
                          size: e.currentTarget.value,
                        };
                        form.setFieldValue("extraDisks", next);
                      }}
                    />
                    <Select
                      label={index === 0 ? "Storage class" : undefined}
                      placeholder="Default"
                      clearable
                      data={storageOptions}
                      value={disk.storageClass || null}
                      onChange={(v) => {
                        const next = [...form.values.extraDisks];
                        next[index] = {
                          ...next[index]!,
                          storageClass: v ?? "",
                        };
                        form.setFieldValue("extraDisks", next);
                      }}
                    />
                    <ActionIcon
                      variant="subtle"
                      color="red"
                      aria-label="Remove disk"
                      onClick={() => {
                        form.setFieldValue(
                          "extraDisks",
                          form.values.extraDisks.filter((_, i) => i !== index),
                        );
                      }}
                    >
                      <IconTrash size={16} />
                    </ActionIcon>
                  </SimpleGrid>
                ))}
              </Stack>
            )}
            <Button
              type="button"
              variant="light"
              size="xs"
              leftSection={<IconPlus size={14} />}
              disabled={form.values.extraDisks.length >= KMC_MAX_EXTRA_DISKS}
              onClick={() => {
                if (form.values.extraDisks.length >= KMC_MAX_EXTRA_DISKS) return;
                form.setFieldValue("extraDisks", [
                  ...form.values.extraDisks,
                  {
                    name: "",
                    size: "10Gi",
                    storageClass: storageClass || "",
                  },
                ]);
              }}
            >
              Add data disk
            </Button>
          </Stack>
          <Divider />
          <Stack gap="xs">
            <Text fw={600} size="sm">
              Networking
            </Text>
            <Text size="xs" c="dimmed">
              The first Multus network supplies the default route when its IP pool has a
              gateway.
            </Text>
            {networks.length === 0 ? (
              <Text size="sm" c="dimmed">
                No Multus attachments — VM will use the pod network (masquerade).
              </Text>
            ) : (
              networks.map((name, index) => (
                <Group key={`net-${index}`} gap="xs" align="flex-end" wrap="nowrap">
                  <Select
                    label={
                      networks.length > 1
                        ? index === 0
                          ? "Primary Multus"
                          : `Multus NIC ${index + 1}`
                        : "Multus network"
                    }
                    placeholder="Select Multus network"
                    description={
                      networks.length > 1 && index === 0
                        ? "Preferred for default route when the pool has a gateway"
                        : undefined
                    }
                    data={optionsForSlot(index)}
                    searchable
                    disabled={!namespace || networksFetcher.state === "loading"}
                    nothingFoundMessage="No Multus NADs in this namespace"
                    value={name || null}
                    onChange={(v) => setNetworkAt(index, v ?? "")}
                    style={{ flex: 1 }}
                  />
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    aria-label={`Remove network ${index + 1}`}
                    onClick={() => removeNetworkAt(index)}
                    mb={4}
                  >
                    <IconTrash size={16} />
                  </ActionIcon>
                </Group>
              ))
            )}
            {networks.length > 0 ? (
              <Switch
                label="Include pod network (management)"
                description="Adds a masquerade pod NIC as the first interface so browser Terminal (SSH port-forward) and HTTPRoute-style access work. Multus stays the default route. Turn off for Multus-only guests."
                checked={form.values.includePodNetwork}
                onChange={(e) =>
                  form.setFieldValue("includePodNetwork", e.currentTarget.checked)
                }
              />
            ) : null}
            <Group gap="sm">
              <Button
                type="button"
                variant="light"
                size="xs"
                leftSection={<IconPlus size={14} />}
                disabled={
                  !namespace ||
                  networks.length >= MAX_NETWORK_ATTACHMENTS ||
                  networks.filter(Boolean).length >= (availableNetworks?.length ?? 0)
                }
                onClick={addNetwork}
              >
                Add network
              </Button>
              {networks.length > 0 ? (
                <Button
                  type="button"
                  variant="subtle"
                  size="xs"
                  color="gray"
                  onClick={() => form.setFieldValue("networks", [])}
                >
                  Use pod network only
                </Button>
              ) : null}
            </Group>
            {selectedNetworkInfos.some((n) => n.ipPool) ? (
              <Stack gap={4}>
                {selectedNetworkInfos.map((n) =>
                  n.ipPool ? (
                    <Text key={n.name} size="xs" c="dimmed">
                      <Text span ff="monospace" c="gray.4">
                        {n.name}
                      </Text>
                      : auto-assigns from pool{" "}
                      <Text span ff="monospace" c="gray.4">
                        {n.ipPool.id}
                      </Text>{" "}
                      ({n.ipPool.cidr}
                      {n.ipPool.gateway
                        ? `, gateway ${n.ipPool.gateway}`
                        : ", no default route"}
                      )
                    </Text>
                  ) : n.name ? (
                    <Text key={n.name} size="xs" c="dimmed">
                      <Text span ff="monospace" c="gray.4">
                        {n.name}
                      </Text>
                      : no IP pool — guest networking left unconfigured by kmc
                    </Text>
                  ) : null,
                )}
                <Text size="xs" c="dimmed">
                  Static addresses are injected via cloud-init netplan and released when
                  the VM is deleted.
                </Text>
              </Stack>
            ) : networks.some(Boolean) ? (
              <Text size="xs" c="dimmed">
                No IP pool configured for the selected Multus network(s) — guest
                networking is left unconfigured by kmc.
              </Text>
            ) : null}
          </Stack>
          <Divider />
          <Switch
            label="Install QEMU guest agent"
            description="Enable soft reboot and guest OS information on supported images."
            checked={form.values.installGuestAgent}
            onChange={(e) =>
              form.setFieldValue("installGuestAgent", e.currentTarget.checked)
            }
          />
          <Switch
            label="Start after launch"
            checked={form.values.start}
            onChange={(e) => form.setFieldValue("start", e.currentTarget.checked)}
          />
        </>
      }
    >
      <MachineName
        value={form.values.name}
        onChange={(v) => form.setFieldValue("name", v)}
        error={form.errors.name}
        plural={plural}
      />
      <Placement
        settings={settings}
        onChange={(changed) => {
          form.setFieldValue("networks", null);
          form.setFieldValue("existingDataVolume", "");
          if (changed) {
            form.setFieldValue("image", "");
            form.setFieldValue("sizeMode", "instancetype");
            form.setFieldValue(
              "extraDisks",
              form.values.extraDisks.map((d) => ({ ...d, storageClass: "" })),
            );
          }
        }}
      />
      <div>
        <Text size="sm" fw={500} mb={6}>
          Disk source
        </Text>
        <SegmentedControl
          aria-label="Disk source"
          fullWidth
          value={form.values.diskSource}
          onChange={(v) => {
            form.setFieldValue(
              "diskSource",
              v === "existingDataVolume" ? "existingDataVolume" : "image",
            );
          }}
          data={[
            { label: "New from image", value: "image" },
            {
              label: "Existing disk",
              value: "existingDataVolume",
              disabled: form.values.count > 1,
            },
          ]}
        />
        {form.values.count > 1 ? (
          <Text size="xs" c="dimmed" mt={6}>
            Each VM gets its own copy of the image.
          </Text>
        ) : null}
      </div>

      {form.values.diskSource === "image" ? (
        <>
          <Select
            label="Image"
            placeholder="Choose a boot image"
            searchable
            allowDeselect={false}
            description={
              selectedImage?.preference
                ? `Applies cluster preference “${selectedImage.preference}”`
                : "Choose the operating system for the new disk."
            }
            data={imageOptions}
            required
            disabled={!catalog}
            value={image || null}
            error={form.errors.image}
            onChange={(v) => form.setFieldValue("image", v ?? "")}
          />
        </>
      ) : (
        <>
          <Select
            label="DataVolume"
            placeholder={namespace ? "Choose a disk" : "Select a namespace first"}
            description="Only available disks in the selected namespace are shown."
            data={dataVolumeOptions}
            required
            searchable
            disabled={!cluster || !namespace || dataVolumesFetcher.state === "loading"}
            nothingFoundMessage="No Succeeded DataVolumes in this namespace"
            value={volume || null}
            error={form.errors.existingDataVolume}
            onChange={(v) => form.setFieldValue("existingDataVolume", v ?? "")}
          />
          <Alert color="yellow" variant="light" title="Reusing an OS disk">
            Wait for the previous VM to release this disk. Cloud-init may skip setup on an
            existing disk, so keep the original SSH key available.
          </Alert>
        </>
      )}
    </LaunchPage>
  );
}
