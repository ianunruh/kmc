import {
  Alert,
  Anchor,
  Badge,
  Button,
  Group,
  Menu,
  Modal,
  Radio,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import {
  IconArrowsRightLeft,
  IconBolt,
  IconCamera,
  IconChevronDown,
  IconCloudComputing,
  IconDeviceDesktop,
  IconDots,
  IconEdit,
  IconKey,
  IconPlayerPause,
  IconPlayerPlay,
  IconPlayerStop,
  IconPower,
  IconRefresh,
  IconRoute,
  IconTerminal2,
  IconTrash,
  IconWorldWww,
} from "@tabler/icons-react";
import { useState } from "react";
import {
  Link,
  Outlet,
  useFetcher,
  useMatch,
  useNavigate,
  useRouteLoaderData,
} from "react-router";
import type { RootLoaderData } from "~/root";
import type { Route } from "./+types/vms.$cluster.$namespace.$name";
import { pageTitle } from "~/lib/brand";
import { formText } from "~/lib/form";
import {
  ConfirmActionModal,
  ConfirmDeleteModal,
  DetailTabs,
  PageHeader,
  PageHeaderFact,
  ResourceFacts,
  ResourceStatus,
  ResourceLink,
} from "~/ui";
import { notifyActionSuccess } from "~/lib/action-feedback";
import { actionFailure } from "~/lib/errors";
import {
  devBoxesListPath,
  canOpenConsole,
  canPause,
  canRestart,
  canSoftReboot,
  canStart,
  canStop,
  canUnpause,
  floatingIpCreatePath,
  httpRouteCreatePath,
  loadBalancerCreatePath,
  portForwardCreatePath,
  vmConsolePath,
  vmEditPath,
  vmTabPath,
  vmTerminalPath,
  vmsListPath,
} from "~/lib/format";
import { hasClusterPrometheus } from "~/lib/k8s/cluster-config.server";
import { getRequestSession } from "~/lib/auth/middleware.server";
import type { VmLifecycleIntent } from "~/lib/types";
import {
  claimVmOwner,
  deleteVm,
  getVm,
  pauseVm,
  restartVm,
  softRebootVm,
  startVm,
  stopVm,
  unpauseVm,
} from "~/vms/vms.server";
import { createVmSnapshot } from "~/snapshots/snapshots.server";
import { useRefresh } from "~/lib/refresh";
import { useFetcherResult } from "~/lib/use-fetcher-result";
import { vmActionLabel } from "~/vms/vm-action";
import { recoveryActive } from "~/vms/recovery";
import { vmNetworkPlanes, type VmDetailActionResult } from "~/vms/vm-detail-shared";

export { vmClientAction as clientAction } from "~/vms/vm-action";

export function meta({ params }: Route.MetaArgs) {
  return [{ title: pageTitle(params.name ?? "VM") }];
}

export async function loader({ params }: Route.LoaderArgs) {
  const { cluster, namespace, name } = params;
  if (!cluster || !namespace || !name) {
    throw new Response("Missing path params", { status: 400 });
  }
  const vm = await getVm(cluster, namespace, name);
  return {
    vm,
    prometheusConfigured: hasClusterPrometheus(cluster),
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const { cluster, namespace, name } = params;
  if (!cluster || !namespace || !name) {
    return { ok: false, error: "Missing path params" };
  }

  const form = await request.formData();
  const intent = formText(form, "intent");

  try {
    if (intent === "stop") {
      await stopVm(cluster, namespace, name);
      return { ok: true, intent };
    }
    if (intent === "start") {
      await startVm(cluster, namespace, name);
      return { ok: true, intent };
    }
    if (intent === "restart") {
      await restartVm(cluster, namespace, name);
      return { ok: true, intent };
    }
    if (intent === "softreboot") {
      await softRebootVm(cluster, namespace, name);
      return { ok: true, intent };
    }
    if (intent === "pause") {
      await pauseVm(cluster, namespace, name);
      return { ok: true, intent };
    }
    if (intent === "unpause") {
      await unpauseVm(cluster, namespace, name);
      return { ok: true, intent };
    }
    if (intent === "delete") {
      const retainDisks = form.get("retainDisks") === "true";
      const result = await deleteVm(cluster, namespace, name, { retainDisks });
      return {
        ok: true,
        intent,
        retainDisks,
        retainedDisks: result.retainedDisks,
      };
    }
    if (intent === "claim-owner") {
      const login = getRequestSession()?.user?.githubLogin?.trim();
      if (!login) {
        return { ok: false, error: "Sign in to claim this VM", intent };
      }
      await claimVmOwner({ cluster, namespace, name, owner: login });
      return { ok: true, intent };
    }
    if (intent === "create-snapshot") {
      const snapshotName = formText(form, "snapshotName").trim() || undefined;
      const result = await createVmSnapshot({
        cluster,
        namespace,
        vmName: name,
        name: snapshotName,
      });
      return { ok: true, intent, snapshotName: result.name };
    }
    return { ok: false, error: `Unknown intent: ${intent}`, intent };
  } catch (err) {
    return actionFailure(`vm.${intent}`, err, {
      intent,
      cluster,
      namespace,
      name,
    });
  }
}

type ConfirmableLifecycleIntent = Extract<
  VmLifecycleIntent,
  "stop" | "restart" | "softreboot" | "pause"
>;

const LIFECYCLE_CONFIRM: Record<
  ConfirmableLifecycleIntent,
  { title: string; confirmLabel: string; message: string }
> = {
  stop: {
    title: "Stop virtual machine",
    confirmLabel: "Stop VM",
    message: "This will shut down the virtual machine.",
  },
  restart: {
    title: "Hard restart virtual machine",
    confirmLabel: "Hard restart",
    message:
      "This tears down the virt-launcher domain and starts a new one (hard restart).",
  },
  softreboot: {
    title: "Soft reboot virtual machine",
    confirmLabel: "Soft reboot",
    message:
      "This requests an ACPI reboot from the guest (soft reboot). Prefer when the guest agent is connected; use hard restart if the guest is unresponsive.",
  },
  pause: {
    title: "Pause virtual machine",
    confirmLabel: "Pause VM",
    message: "This will pause the virtual machine. It can be unpaused later.",
  },
};

export default function VmDetailLayout({ loaderData }: Route.ComponentProps) {
  const { vm } = loaderData;
  const root = useRouteLoaderData("root") as RootLoaderData | undefined;
  const isDevBox = vm.resource === "devbox";
  const backPath = isDevBox ? devBoxesListPath() : vmsListPath();
  const fetcher = useFetcher<VmDetailActionResult>({
    key: `vm-action:${vm.cluster}/${vm.namespace}/${vm.name}`,
  });
  const navigate = useNavigate();
  const { refreshNow } = useRefresh();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [retainDisks, setRetainDisks] = useState(false);
  const [confirmIntent, setConfirmIntent] = useState<ConfirmableLifecycleIntent | null>(
    null,
  );
  const [createSnapshotOpen, setCreateSnapshotOpen] = useState(false);
  const [snapshotNameInput, setSnapshotNameInput] = useState("");
  const recovering = recoveryActive(vm.annotations);
  const onRecoveryTab = useMatch("/vms/:cluster/:namespace/:name/recovery");
  const busy = fetcher.state !== "idle" || recovering;

  useFetcherResult(fetcher, (data) => {
    if (data.ok) {
      if (data.intent === "delete") {
        if (data.retainDisks) {
          const disks = data.retainedDisks ?? [];
          notifyActionSuccess(
            "Done",
            disks.length > 0
              ? `VM deleted; disks retained: ${disks.join(", ")}`
              : "VM deleted; no owned disks were retained",
          );
        } else {
          notifyActionSuccess("Done", "VM delete requested");
        }
        void navigate(backPath);
        return;
      }
      if (data.intent === "create-snapshot") {
        notifyActionSuccess(
          "Done",
          data.snapshotName
            ? `Snapshot ${data.snapshotName} created`
            : "Snapshot created",
        );
      } else if (data.intent === "claim-owner") {
        notifyActionSuccess("Owner claimed", vm.name);
      } else {
        notifyActionSuccess(`${vmActionLabel(data.intent)} requested`, vm.name);
      }
      refreshNow();
    }
  });

  function openDelete() {
    setRetainDisks(false);
    setDeleteOpen(true);
  }

  function closeDelete() {
    setRetainDisks(false);
    setDeleteOpen(false);
  }

  function submitIntent(
    intent: VmLifecycleIntent | "claim-owner",
    options?: { retainDisks?: boolean },
  ) {
    const payload: Record<string, string> = { intent };
    if (intent === "delete") {
      payload.retainDisks = options?.retainDisks ? "true" : "false";
    }
    // Refresh only after success so a failed reload cannot hide the action error.
    void fetcher.submit(payload, { method: "post", defaultShouldRevalidate: false });
  }

  const intentBusy = (intent: string) =>
    busy && fetcher.formData?.get("intent") === intent;

  const confirmConfig = confirmIntent ? LIFECYCLE_CONFIRM[confirmIntent] : null;

  const { vpcPrefill, hasPodNetwork } = vmNetworkPlanes(vm.networks);

  return (
    <Stack gap="md" w="100%" maw="64rem" mx="auto">
      <PageHeader
        back={{ label: isDevBox ? "Dev Boxes" : "Virtual Machines", to: backPath }}
        title={vm.name}
        badges={
          <>
            <ResourceStatus resource={vm} listPath={vmsListPath} />
            {vm.ready && (
              <Badge size="sm" variant="outline" color="teal">
                ready
              </Badge>
            )}
          </>
        }
        facts={
          <ResourceFacts resource={vm} listPath={vmsListPath}>
            <PageHeaderFact label="Owner">
              {vm.owner ? (
                <ResourceLink to={vmsListPath({ cluster: vm.cluster, owner: vm.owner })}>
                  {vm.owner}
                </ResourceLink>
              ) : root?.user?.githubLogin ? (
                <Button
                  size="compact-xs"
                  variant="light"
                  loading={intentBusy("claim-owner")}
                  disabled={busy}
                  onClick={() => submitIntent("claim-owner")}
                >
                  Claim
                </Button>
              ) : null}
            </PageHeaderFact>
          </ResourceFacts>
        }
        actions={
          <>
            <Menu shadow="md" width={220} position="bottom-start">
              <Menu.Target>
                <Button
                  variant="filled"
                  leftSection={<IconTerminal2 size={18} />}
                  rightSection={<IconChevronDown size={14} />}
                  disabled={!canOpenConsole(vm)}
                  title={
                    canOpenConsole(vm)
                      ? "Open a console"
                      : "Console requires a live VMI (Running)"
                  }
                >
                  Console
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item
                  component={Link}
                  to={vmTerminalPath(vm)}
                  leftSection={<IconTerminal2 size={14} />}
                  disabled={!canOpenConsole(vm)}
                >
                  SSH terminal
                </Menu.Item>
                <Menu.Item
                  component={Link}
                  to={vmConsolePath(vm)}
                  leftSection={<IconDeviceDesktop size={14} />}
                  disabled={!canOpenConsole(vm)}
                >
                  Serial console
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>

            <Menu shadow="md" width={220} position="bottom-start">
              <Menu.Target>
                <Button
                  variant="default"
                  leftSection={<IconPower size={16} />}
                  rightSection={<IconChevronDown size={14} />}
                  disabled={busy}
                  loading={
                    intentBusy("start") ||
                    intentBusy("stop") ||
                    intentBusy("restart") ||
                    intentBusy("softreboot") ||
                    intentBusy("pause") ||
                    intentBusy("unpause")
                  }
                >
                  Power
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item
                  leftSection={<IconPlayerPlay size={14} />}
                  disabled={!canStart(vm) || busy}
                  onClick={() => submitIntent("start")}
                >
                  Start
                </Menu.Item>
                <Menu.Item
                  leftSection={<IconPlayerStop size={14} />}
                  disabled={!canStop(vm) || busy}
                  title={
                    vm.status === "Paused" ? "Unpause the VM before stopping" : undefined
                  }
                  onClick={() => setConfirmIntent("stop")}
                >
                  Stop
                </Menu.Item>
                <Menu.Divider />
                <Menu.Item
                  leftSection={<IconRefresh size={14} />}
                  disabled={!canSoftReboot(vm) || busy}
                  title={
                    canSoftReboot(vm)
                      ? "ACPI soft reboot (guest-initiated)"
                      : "Soft reboot requires a Running guest"
                  }
                  onClick={() => setConfirmIntent("softreboot")}
                >
                  Soft reboot
                </Menu.Item>
                <Menu.Item
                  leftSection={<IconBolt size={14} />}
                  disabled={!canRestart(vm) || busy}
                  title="Tear down and recreate the domain"
                  onClick={() => setConfirmIntent("restart")}
                >
                  Hard restart
                </Menu.Item>
                <Menu.Divider />
                {canUnpause(vm) ? (
                  <Menu.Item
                    leftSection={<IconPlayerPlay size={14} />}
                    disabled={busy}
                    onClick={() => submitIntent("unpause")}
                  >
                    Unpause
                  </Menu.Item>
                ) : (
                  <Menu.Item
                    leftSection={<IconPlayerPause size={14} />}
                    disabled={!canPause(vm) || busy}
                    onClick={() => setConfirmIntent("pause")}
                  >
                    Pause
                  </Menu.Item>
                )}
              </Menu.Dropdown>
            </Menu>

            {(vpcPrefill || hasPodNetwork) && (
              <Menu shadow="md" width={240} position="bottom-start">
                <Menu.Target>
                  <Button
                    variant="default"
                    leftSection={<IconWorldWww size={16} />}
                    rightSection={<IconChevronDown size={14} />}
                  >
                    Expose
                  </Button>
                </Menu.Target>
                <Menu.Dropdown>
                  {vpcPrefill && (
                    <>
                      <Menu.Label>VPC plane</Menu.Label>
                      <Menu.Item
                        component={Link}
                        to={floatingIpCreatePath({
                          cluster: vpcPrefill.cluster,
                          namespace: vpcPrefill.namespace,
                          vpc: vpcPrefill.name,
                          targetVm: vm.name,
                          mode: "associate",
                        })}
                        leftSection={<IconWorldWww size={14} />}
                      >
                        Floating IP
                      </Menu.Item>
                      <Menu.Item
                        component={Link}
                        to={portForwardCreatePath({
                          cluster: vpcPrefill.cluster,
                          namespace: vpcPrefill.namespace,
                          vpc: vpcPrefill.name,
                          targetVm: vm.name,
                        })}
                        leftSection={<IconArrowsRightLeft size={14} />}
                      >
                        Port forward
                      </Menu.Item>
                    </>
                  )}
                  {vpcPrefill && hasPodNetwork && <Menu.Divider />}
                  {hasPodNetwork && (
                    <>
                      <Menu.Label>Pod plane</Menu.Label>
                      <Menu.Item
                        component={Link}
                        to={httpRouteCreatePath({
                          cluster: vm.cluster,
                          namespace: vm.namespace,
                          vmName: vm.name,
                        })}
                        leftSection={<IconRoute size={14} />}
                      >
                        HTTP Route
                      </Menu.Item>
                      <Menu.Item
                        component={Link}
                        to={loadBalancerCreatePath({
                          cluster: vm.cluster,
                          namespace: vm.namespace,
                          vmName: vm.name,
                        })}
                        leftSection={<IconCloudComputing size={14} />}
                      >
                        Load balancer
                      </Menu.Item>
                    </>
                  )}
                </Menu.Dropdown>
              </Menu>
            )}

            <Button
              component={Link}
              to={vmEditPath(vm)}
              disabled={recovering}
              variant="default"
              leftSection={<IconEdit size={16} />}
            >
              Edit
            </Button>

            <Menu shadow="md" width={180} position="bottom-start">
              <Menu.Target>
                <Button
                  variant="default"
                  leftSection={<IconDots size={16} />}
                  aria-label="More actions"
                >
                  More
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item
                  leftSection={<IconCamera size={14} />}
                  disabled={busy}
                  onClick={() => {
                    setSnapshotNameInput("");
                    setCreateSnapshotOpen(true);
                  }}
                >
                  Snapshot
                </Menu.Item>
                <Menu.Item
                  component={Link}
                  to={vmTabPath(vm, "recovery")}
                  leftSection={<IconKey size={14} />}
                >
                  Recover access
                </Menu.Item>
                <Menu.Divider />
                <Menu.Item
                  color="red"
                  leftSection={<IconTrash size={14} />}
                  disabled={busy}
                  onClick={openDelete}
                >
                  Delete
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </>
        }
      />

      {!busy && fetcher.data?.error && (
        <Alert
          color="red"
          title={`${vmActionLabel(fetcher.data.intent)} failed for ${vm.name}`}
          withCloseButton
          closeButtonLabel="Dismiss action error"
          onClose={() => fetcher.reset()}
          style={{ overflowWrap: "anywhere" }}
        >
          {fetcher.data.error}
        </Alert>
      )}

      {recovering && !onRecoveryTab && (
        <Alert color="blue">
          Offline recovery is in progress.{" "}
          <Anchor component={Link} to={vmTabPath(vm, "recovery")}>
            View recovery
          </Anchor>
        </Alert>
      )}

      {vm.restartRequired && !recovering && (
        <Alert color="orange" variant="light" title="Restart required">
          {vm.restartRequiredMessage?.trim() ||
            "KubeVirt applied a LiveUpdate that still needs a guest reboot to take full effect."}{" "}
          Use Soft reboot when the guest agent is connected, or Hard restart if the guest
          is unresponsive.
        </Alert>
      )}

      {vm.message && (
        <Alert color="yellow" variant="light" title="Status message">
          {vm.message}
        </Alert>
      )}

      <DetailTabs
        items={[
          { label: "Overview", to: vmTabPath(vm, "overview"), end: true },
          ...(loaderData.prometheusConfigured
            ? [{ label: "Metrics", to: vmTabPath(vm, "metrics") }]
            : []),
          { label: "Details", to: vmTabPath(vm, "details") },
          { label: "Networking", to: vmTabPath(vm, "networking") },
          { label: "Storage", to: vmTabPath(vm, "storage") },
          { label: "Recovery", to: vmTabPath(vm, "recovery") },
          { label: "Events", to: vmTabPath(vm, "events") },
          { label: "YAML", to: vmTabPath(vm, "yaml") },
        ]}
      />

      <Outlet />

      <ConfirmActionModal
        opened={confirmIntent != null}
        title={confirmConfig?.title ?? ""}
        confirmLabel={confirmConfig?.confirmLabel}
        message={
          <>
            {confirmConfig?.message}{" "}
            <Text span fw={700}>
              {vm.cluster}/{vm.namespace}/{vm.name}
            </Text>
          </>
        }
        loading={busy}
        onClose={() => setConfirmIntent(null)}
        onConfirm={() => {
          if (!confirmIntent) return;
          const intent = confirmIntent;
          setConfirmIntent(null);
          submitIntent(intent);
        }}
      />

      <ConfirmDeleteModal
        opened={deleteOpen}
        resourceName={vm.name}
        identity={`${vm.cluster}/${vm.namespace}/${vm.name}`}
        title="Delete virtual machine"
        confirmLabel="Delete VM"
        warning={
          retainDisks
            ? "The VirtualMachine will be removed; root DataVolumes stay in the namespace for reuse."
            : "Root DataVolumes referenced by this VM will also be deleted."
        }
        loading={busy}
        onClose={closeDelete}
        extra={
          <Radio.Group
            label="Disks"
            value={retainDisks ? "retain" : "destroy"}
            onChange={(v) => setRetainDisks(v === "retain")}
          >
            <Stack gap="xs" mt={6}>
              <Radio
                value="destroy"
                label="Delete VM and disks"
                description="Root DataVolumes will be deleted after the VM."
              />
              <Radio
                value="retain"
                label="Delete VM, keep disks"
                description="Root DataVolumes remain for reuse on launch."
              />
            </Stack>
          </Radio.Group>
        }
        onConfirm={() => {
          closeDelete();
          submitIntent("delete", { retainDisks });
        }}
      />

      <Modal
        opened={createSnapshotOpen}
        onClose={() => setCreateSnapshotOpen(false)}
        title="Create snapshot"
        centered
      >
        <Stack gap="md">
          <Text size="sm">
            Capture a point-in-time snapshot of{" "}
            <Text span fw={700}>
              {vm.cluster}/{vm.namespace}/{vm.name}
            </Text>
            . Leave the name empty to auto-generate one.
          </Text>
          {vm.hasVmi && !vm.guestAgent?.connected && (
            <Alert color="gray" variant="light" title="Crash-consistent">
              Guest agent is not connected — this online snapshot will not freeze
              filesystems.
            </Alert>
          )}
          <TextInput
            label="Snapshot name"
            description="DNS label; optional"
            placeholder="auto: {vm}-{timestamp}"
            value={snapshotNameInput}
            onChange={(e) => setSnapshotNameInput(e.currentTarget.value)}
            disabled={busy}
          />
          <Group justify="flex-end">
            <Button
              variant="default"
              onClick={() => setCreateSnapshotOpen(false)}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button
              loading={intentBusy("create-snapshot")}
              onClick={() => {
                setCreateSnapshotOpen(false);
                const payload: Record<string, string> = { intent: "create-snapshot" };
                const n = snapshotNameInput.trim();
                if (n) payload.snapshotName = n;
                void fetcher.submit(payload, {
                  method: "post",
                  defaultShouldRevalidate: false,
                });
              }}
            >
              Create snapshot
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}
