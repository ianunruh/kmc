import {
  Alert,
  Button,
  Code,
  NumberInput,
  Select,
  SimpleGrid,
  Stack,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import { IconRefresh } from "@tabler/icons-react";
import { useMemo, useState } from "react";
import { useFetcher, useRouteLoaderData } from "react-router";
import type { Route } from "./+types/routers.$cluster.$namespace.$name.appliance";
import type { loader as detailLoader } from "./routers.$cluster.$namespace.$name";
import { ConfirmActionModal, DetailSection } from "~/ui";
import { notifyActionError, notifyActionSuccess } from "~/lib/action-feedback";
import { routerPath } from "~/lib/format";
import {
  instanceTypeSelectData,
  preferredInstanceTypeName,
} from "~/instancetypes/options";
import { getClusterCatalog } from "~/lib/k8s/catalog.server";
import { useRefresh } from "~/lib/refresh";
import { useFetcherResult } from "~/lib/use-fetcher-result";
import { tracedLoader } from "~/lib/request-traces.server";

const LAYOUT_ID = "routes/routers.$cluster.$namespace.$name";

export const loader = tracedLoader(async ({ params }: Route.LoaderArgs) => {
  const { cluster } = params;
  if (!cluster) {
    throw new Response("Missing path params", { status: 400 });
  }
  let catalog: Awaited<ReturnType<typeof getClusterCatalog>> | null = null;
  let catalogError: string | null = null;
  try {
    catalog = await getClusterCatalog(cluster);
  } catch (err) {
    catalogError = err instanceof Error ? err.message : String(err);
  }
  return { catalog, catalogError };
});

export default function RouterApplianceTab({ loaderData }: Route.ComponentProps) {
  const { catalog, catalogError } = loaderData;
  const { router, sshKeys, signedIn } = useRouteLoaderData(LAYOUT_ID) as Awaited<
    ReturnType<typeof detailLoader>
  >;
  const fetcher = useFetcher<{
    ok?: boolean;
    error?: string;
    intent?: string;
  }>();
  const { refreshNow } = useRefresh();
  const [sshMode, setSshMode] = useState<"saved" | "paste">(
    signedIn && sshKeys.length > 0 ? "saved" : "paste",
  );
  const [savedKeyId, setSavedKeyId] = useState(sshKeys[0]?.id ?? "");
  const [sshPaste, setSshPaste] = useState("");
  const [recreateConfirmOpen, setRecreateConfirmOpen] = useState(false);

  const imageOptions = useMemo(() => {
    if (!catalog) return [];
    return catalog.images.map((img) => ({
      value: `${img.namespace}/${img.name}`,
      label: `${img.name}${img.capacity ? ` (${img.capacity})` : ""}`,
    }));
  }, [catalog]);
  const applianceImage = router.appliance
    ? `${router.appliance.imageNamespace}/${router.appliance.imageName}`
    : "";
  const defaultImage =
    (applianceImage &&
      imageOptions.some((o) => o.value === applianceImage) &&
      applianceImage) ||
    imageOptions.find((o) => o.value.includes("ubuntu"))?.value ||
    imageOptions[0]?.value ||
    applianceImage ||
    "";
  const hasInstanceTypes = Boolean(catalog?.hasInstanceTypes);
  const instanceTypeOptions = useMemo(
    () => instanceTypeSelectData(catalog?.instanceTypes ?? []),
    [catalog],
  );
  const defaultInstanceType =
    router.appliance?.instanceType ||
    preferredInstanceTypeName(catalog?.instanceTypes ?? []);

  const [image, setImage] = useState(defaultImage);
  const [diskSize, setDiskSize] = useState(router.appliance?.diskSize?.trim() || "10Gi");
  const [storageClass, setStorageClass] = useState(
    router.appliance?.storageClass ?? catalog?.defaultStorageClass ?? "",
  );
  const [sizeMode, setSizeMode] = useState<"instancetype" | "manual">(() => {
    if (router.appliance) {
      return router.appliance.instanceType ? "instancetype" : "manual";
    }
    return hasInstanceTypes && defaultInstanceType ? "instancetype" : "manual";
  });
  const [instanceType, setInstanceType] = useState(defaultInstanceType ?? "");
  const [cpuCores, setCpuCores] = useState(router.appliance?.cpuCores ?? 1);
  const [memory, setMemory] = useState(router.appliance?.memory ?? "1Gi");

  const busy = fetcher.state !== "idle";
  const recreateDisabled =
    busy ||
    !image ||
    (sshMode === "paste" && !sshPaste.trim()) ||
    (sshMode === "saved" && !savedKeyId) ||
    (sizeMode === "instancetype" && !instanceType) ||
    (sizeMode === "manual" && !memory.trim());

  useFetcherResult(fetcher, (data) => {
    if (data.error) {
      notifyActionError("Action failed", data.error);
    } else if (data.ok) {
      notifyActionSuccess(
        "Done",
        "Appliance rebuild requested — wait for the new VM to become Ready",
      );
      setRecreateConfirmOpen(false);
      refreshNow();
    }
  });

  function submitRecreateVm() {
    const fd = new FormData();
    fd.set("intent", "recreate-vm");
    fd.set("image", image);
    fd.set("diskSize", diskSize.trim() || "10Gi");
    if (storageClass) fd.set("storageClass", storageClass);
    fd.set("sizeMode", sizeMode);
    if (sizeMode === "instancetype") {
      fd.set("instanceType", instanceType);
    } else {
      fd.set("cpuCores", String(cpuCores));
      fd.set("memory", memory.trim());
    }
    fd.set("sshKeyMode", sshMode);
    if (sshMode === "saved") fd.set("savedSshKeyId", savedKeyId);
    else fd.set("sshPublicKey", sshPaste.trim());
    // Layout action shares this URL; ".." skips the layout, "." uses ?index (405).
    void fetcher.submit(fd, { method: "post", action: routerPath(router) });
    setRecreateConfirmOpen(false);
  }

  function requestRecreateVm() {
    // Existing appliance: confirm destructive delete of VM + root disk.
    if (!router.vmMissing) {
      setRecreateConfirmOpen(true);
      return;
    }
    submitRecreateVm();
  }

  return (
    <Stack gap="md">
      <DetailSection
        title={router.vmMissing ? "Recreate appliance VM" : "Rebuild appliance VM"}
      >
        <Stack gap="sm">
          <Text size="sm" c="dimmed">
            {router.vmMissing
              ? "Rebuilds the KubeVirt VM from this router's policy (stable MACs, gateway IPs, leases, and floating IPs). Cloud-init is regenerated with a new agent token and SSH keys (including the platform console key for browser Terminal)."
              : "Deletes the appliance VirtualMachine and root disk, then the controller rebuilds them from this Router CR. Gateway IPs, Multus MACs, policy, floating IPs, and guest leases stay. Use this to rotate SSH keys, change image/size, or fix browser Terminal auth. Brief DHCP/SNAT downtime while the new clone boots."}
          </Text>
          {!router.vmMissing && (
            <Alert color="orange" variant="light" title="Destructive rebuild">
              Root disk state is discarded. Guest VMs on attached VPCs keep their disks;
              they only lose the router until the new appliance is Ready.
            </Alert>
          )}
          {catalogError && (
            <Alert color="red" variant="light" title="Catalog unavailable">
              {catalogError}
            </Alert>
          )}
          <Select
            label="Image"
            data={
              imageOptions.length > 0
                ? imageOptions
                : applianceImage
                  ? [{ value: applianceImage, label: applianceImage }]
                  : []
            }
            value={image || null}
            onChange={(v) => setImage(v ?? "")}
            searchable
            required
            disabled={Boolean(catalogError) && imageOptions.length === 0}
          />
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <TextInput
              label="Disk size"
              value={diskSize}
              onChange={(e) => setDiskSize(e.currentTarget.value)}
              required
            />
            <Select
              label="Storage class"
              data={(catalog?.storageClasses ?? []).map((s) => s.name)}
              value={storageClass || null}
              onChange={(v) => setStorageClass(v ?? "")}
              clearable
              searchable
            />
          </SimpleGrid>
          {hasInstanceTypes ? (
            <Select
              label="Size mode"
              data={[
                { value: "instancetype", label: "Instance type" },
                { value: "manual", label: "CPU / memory" },
              ]}
              value={sizeMode}
              onChange={(v) => setSizeMode(v === "manual" ? "manual" : "instancetype")}
            />
          ) : null}
          {sizeMode === "instancetype" && hasInstanceTypes ? (
            <Select
              label="Instance type"
              data={instanceTypeOptions}
              value={instanceType || null}
              onChange={(v) => setInstanceType(v ?? "")}
              searchable
              required
            />
          ) : (
            <SimpleGrid cols={2}>
              <NumberInput
                label="CPU cores"
                min={1}
                value={cpuCores}
                onChange={(v) => setCpuCores(typeof v === "number" ? v : 1)}
              />
              <TextInput
                label="Memory"
                value={memory}
                onChange={(e) => setMemory(e.currentTarget.value)}
                required
              />
            </SimpleGrid>
          )}
          {signedIn && sshKeys.length > 0 && (
            <Select
              label="SSH key"
              data={[
                ...sshKeys.map((k) => ({
                  value: k.id,
                  label: `${k.name} (${k.fingerprint})`,
                })),
                { value: "__paste__", label: "Paste a key…" },
              ]}
              value={sshMode === "saved" ? savedKeyId : "__paste__"}
              onChange={(v) => {
                if (v === "__paste__" || !v) {
                  setSshMode("paste");
                } else {
                  setSshMode("saved");
                  setSavedKeyId(v);
                }
              }}
            />
          )}
          {(sshMode === "paste" || !signedIn || sshKeys.length === 0) && (
            <Textarea
              label="SSH public key"
              description="Your key, plus the platform console key for browser Terminal"
              minRows={2}
              value={sshPaste}
              onChange={(e) => setSshPaste(e.currentTarget.value)}
              required
            />
          )}
          <Button
            leftSection={<IconRefresh size={14} />}
            loading={busy}
            disabled={recreateDisabled}
            color={router.vmMissing ? undefined : "orange"}
            onClick={requestRecreateVm}
          >
            {router.vmMissing ? "Recreate appliance VM" : "Rebuild appliance VM"}
          </Button>
        </Stack>
      </DetailSection>

      <ConfirmActionModal
        opened={recreateConfirmOpen}
        onClose={() => setRecreateConfirmOpen(false)}
        title="Rebuild appliance VM"
        confirmLabel="Delete disk and rebuild"
        confirmColor="orange"
        loading={busy}
        message={
          <Stack gap="sm">
            <Text size="sm">
              This deletes VirtualMachine <Code>{router.vmName}</Code> and DataVolume{" "}
              <Code>{router.vmName}-root</Code>, then the controller clones a fresh image
              and re-runs cloud-init (new SSH keys + agent token).
            </Text>
            <Text size="sm">
              DHCP, DNS, and SNAT on this router will be down until the new appliance is
              Ready. Policy, gateway IPs, and Multus MACs are preserved.
            </Text>
          </Stack>
        }
        onConfirm={submitRecreateVm}
      />
    </Stack>
  );
}
