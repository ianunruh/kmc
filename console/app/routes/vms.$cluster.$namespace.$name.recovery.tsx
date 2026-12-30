import {
  Alert,
  Button,
  Code,
  CopyButton,
  Group,
  Loader,
  Modal,
  Stack,
  Text,
} from "@mantine/core";
import {
  IconCheck,
  IconCopy,
  IconDeviceDesktop,
  IconKey,
  IconLock,
} from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { Link, useFetcher, useRevalidator } from "react-router";
import type { Route } from "./+types/vms.$cluster.$namespace.$name.recovery";
import { isEdgeOidc, isImpersonateMode } from "~/lib/auth/mode.server";
import { canOpenConsole, vmConsolePath } from "~/lib/format";
import { loadSshAccess } from "~/launch/launch.server";
import { GithubSignIn, SshAccess, useLaunchKey } from "~/launch/ssh-access";
import "~/launch/launch.css";
import { ConfirmActionModal, DetailSection, RelativeTime } from "~/ui";
import { getConsoleSshUser } from "~/vms/console-ssh-key.server";
import {
  INTERRUPTED_AFTER_MS,
  canCancelRecovery,
  recoveryActive,
  recoveryBlockReason,
  recoveryState,
  type RecoveryAction,
} from "~/vms/recovery";
import { recentLogin, recoverRequest } from "~/vms/recovery-action.server";
import { useVmDetail } from "~/vms/vm-detail-shared";

export async function loader({ request }: Route.LoaderArgs) {
  return {
    access: await loadSshAccess(),
    guest: getConsoleSshUser(),
    enabled: isImpersonateMode(),
    fresh: !!(await recentLogin(request)),
    recoveryPath: isEdgeOidc()
      ? new URL(request.url).pathname.replace(/\.data$/, "")
      : null,
    now: Date.now(),
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  return recoverRequest(request, params);
}

export default function RecoveryTab({ loaderData }: Route.ComponentProps) {
  const { vm } = useVmDetail();
  return <RecoveryPanel key={vm.uid} loaderData={loaderData} />;
}

function RecoveryPanel({
  loaderData,
}: {
  loaderData: Route.ComponentProps["loaderData"];
}) {
  const { vm } = useVmDetail();
  const { guest, enabled, fresh, access, now } = loaderData;
  const ssh = useLaunchKey(access);
  const fetcher = useFetcher<typeof action>();
  const finish = useFetcher<typeof action>();
  const [confirm, setConfirm] = useState<RecoveryAction>();
  const [cancelId, setCancelId] = useState<string>();
  const active = recoveryActive(vm.annotations);
  const state = recoveryState(vm.annotations);
  const { revalidate } = useRevalidator();
  const busy = fetcher.state !== "idle" || finish.state !== "idle";
  const running = vm.status === "Running" && vm.runStrategy === "Always";
  const stopped = vm.status === "Stopped" && vm.runStrategy === "Halted";
  const result = fetcher.data;
  const password =
    result && "password" in result && result.id === state?.id && result.uid === vm.uid
      ? result.password
      : undefined;
  const interrupted = state && active && now - state.started >= INTERRUPTED_AFTER_MS;
  const cancelling = state?.phase === "cancelling";
  const imageUnavailable = state?.phase === "preparing" && state.imagePullFailed;
  const booting =
    state?.phase === "succeeded" &&
    state.restart &&
    vm.runStrategy === "Always" &&
    !running &&
    now - state.started < INTERRUPTED_AFTER_MS;
  const polling = (active && (!interrupted || cancelling)) || booting;

  useEffect(() => {
    if (!polling) return;
    const timer = window.setInterval(() => void revalidate(), 4000);
    return () => window.clearInterval(timer);
  }, [polling, revalidate]);

  const blocked = recoveryBlockReason(vm.labels, vm.annotations);
  if (blocked || !vm.uid)
    return (
      <Alert color="yellow" title="Recovery unavailable">
        {blocked ??
          "KMC could not verify the VM identity. Refresh the page and try again."}
      </Alert>
    );
  if (!enabled)
    return (
      <Alert color="yellow">
        Offline recovery requires GitHub sign-in and Kubernetes impersonation.
      </Alert>
    );

  function submit() {
    if (!confirm || !vm.uid) return;
    void fetcher.submit(
      { uid: vm.uid, intent: confirm, ...(confirm === "add-key" ? ssh.fields : {}) },
      { method: "post" },
    );
    setConfirm(undefined);
  }

  function cancel(id: string) {
    if (!vm.uid) return;
    void finish.submit({ uid: vm.uid, intent: "cancel", id }, { method: "post" });
    setCancelId(undefined);
  }

  return (
    <Stack gap="md">
      {result && "error" in result && (
        <Alert color="red" title="Recovery unavailable">
          {result.error}
        </Alert>
      )}
      {active && finish.data && "error" in finish.data && (
        <Alert color="red">{finish.data.error}</Alert>
      )}
      {active && (
        <Alert
          color={interrupted || imageUnavailable ? "yellow" : "blue"}
          title={
            cancelling
              ? "Cancelling recovery"
              : interrupted
                ? "Check interrupted recovery"
                : state?.phase === "stopping"
                  ? "Waiting for the root disk"
                  : imageUnavailable
                    ? "Could not pull the recovery image"
                    : state?.phase === "preparing"
                      ? "Waiting for the recovery helper"
                      : "Updating the root disk"
          }
        >
          <Stack gap="xs">
            {cancelling ? (
              <>
                <Text size="sm">
                  Waiting for the recovery job to stop and release the disk. The VM will
                  stay stopped.
                </Text>
                <Button
                  w="fit-content"
                  variant="default"
                  disabled={!fresh}
                  loading={busy}
                  onClick={() => cancel(state.id)}
                >
                  Check cancellation
                </Button>
              </>
            ) : interrupted ? (
              <>
                <Text size="sm">
                  Check that the job has finished and release the disk. If the result is
                  unknown, the VM stays stopped.
                </Text>
                <Button
                  w="fit-content"
                  disabled={!fresh}
                  loading={busy}
                  onClick={() =>
                    void finish.submit(
                      { uid: state.uid, intent: "finish", id: state.id },
                      { method: "post" },
                    )
                  }
                >
                  Check and finish
                </Button>
              </>
            ) : (
              <Group wrap="nowrap">
                <Loader size="sm" />
                <Text size="sm">
                  {imageUnavailable &&
                    "Kubernetes is retrying. You can cancel and try again when the image is available. "}
                  {password ? "Keep this page open to see the temporary password. " : ""}
                  {state?.phase === "editing"
                    ? "Recovery can no longer be cancelled safely."
                    : !imageUnavailable && "This can take several minutes."}
                </Text>
              </Group>
            )}
            {state && canCancelRecovery(state) && (
              <>
                <Button
                  w="fit-content"
                  variant="default"
                  disabled={!fresh}
                  loading={busy}
                  onClick={() => setCancelId(state.id)}
                >
                  Cancel recovery
                </Button>
                <Modal
                  opened={cancelId === state.id}
                  onClose={() => setCancelId(undefined)}
                  title="Cancel recovery?"
                  centered
                >
                  <Stack>
                    <Text size="sm">
                      Cancel the{" "}
                      {state.action === "reset-root"
                        ? "password reset"
                        : "SSH key addition"}{" "}
                      for <strong>{vm.name}</strong>? The VM will stay stopped. You can
                      retry recovery once the disk is free.
                    </Text>
                    <Group justify="flex-end">
                      <Button variant="default" onClick={() => setCancelId(undefined)}>
                        Keep waiting
                      </Button>
                      <Button
                        color="red"
                        disabled={!fresh || busy}
                        onClick={() => cancel(state.id)}
                      >
                        Cancel recovery
                      </Button>
                    </Group>
                  </Stack>
                </Modal>
              </>
            )}
          </Stack>
        </Alert>
      )}
      {state?.phase === "cancelled" && (
        <Alert color="blue" title="Recovery cancelled">
          Recovery stopped before the disk edit. The VM was left stopped.
        </Alert>
      )}
      {state?.phase === "failed" && (
        <Alert color="red" title="Recovery did not complete">
          The VM was left stopped.{" "}
          {state.imagePullFailed
            ? "Kubernetes could not pull the recovery image. Verify the image is available before retrying."
            : "Check the root disk layout, guest account and recovery job events before retrying."}
        </Alert>
      )}
      {state?.phase === "succeeded" && (
        <Alert
          color="teal"
          title={state.action === "reset-root" ? "Root password reset" : "SSH key added"}
        >
          <Stack gap="xs">
            <Text size="sm" suppressHydrationWarning>
              Last recovery started <RelativeTime value={state.started} />.
              {booting && " Waiting for the VM to start."}
            </Text>
            {state.action === "reset-root" &&
              (password ? (
                <>
                  <Text size="sm">
                    Save this temporary password now. You cannot retrieve it after leaving
                    this page.
                  </Text>
                  <Group gap="xs">
                    <Code style={{ overflowWrap: "anywhere", userSelect: "all" }}>
                      {password}
                    </Code>
                    <CopyButton value={password}>
                      {({ copied, copy }) => (
                        <Button
                          size="xs"
                          variant="default"
                          onClick={copy}
                          leftSection={
                            copied ? <IconCheck size={14} /> : <IconCopy size={14} />
                          }
                        >
                          {copied ? "Copied" : "Copy"}
                        </Button>
                      )}
                    </CopyButton>
                    <Button size="xs" variant="subtle" onClick={() => fetcher.reset()}>
                      Dismiss
                    </Button>
                  </Group>
                  <Text size="sm">
                    Sign in as root on the serial console and choose a new password when
                    prompted.
                  </Text>
                </>
              ) : (
                <Text size="sm">
                  The temporary password is no longer available. Reset it again if you
                  lost it.
                </Text>
              ))}
            {stopped && <Text size="sm">Use Power → Start to boot the VM.</Text>}
            {canOpenConsole(vm) && state.action === "reset-root" && (
              <Button
                component={Link}
                to={vmConsolePath(vm)}
                target="_blank"
                rel="noopener"
                variant="default"
                leftSection={<IconDeviceDesktop size={16} />}
                w="fit-content"
              >
                Open serial console
              </Button>
            )}
          </Stack>
        </Alert>
      )}
      {!fresh && (
        <Alert color="yellow" title="Confirm your identity">
          <Stack gap="xs" align="flex-start">
            <Text size="sm">
              Sign in again to authorize recovery for the next 15 minutes.
            </Text>
            {loaderData.recoveryPath ? (
              <form action="/auth/recovery" method="post">
                <input type="hidden" name="back" value={loaderData.recoveryPath} />
                <Button type="submit" size="xs">
                  Confirm with Dex
                </Button>
              </form>
            ) : (
              <GithubSignIn canSignIn={access.canSignIn} />
            )}
          </Stack>
        </Alert>
      )}
      {!active && (
        <>
          <Alert color="yellow" title="Offline recovery">
            Use only with an unencrypted Ubuntu system disk.{" "}
            {running
              ? "KMC will shut down this VM and start it again after a successful edit."
              : stopped
                ? "This VM will stay stopped."
                : "Wait for the VM to be running (Always) or stopped (Halted)."}{" "}
            Take a snapshot first if you need a rollback point.
          </Alert>
          <DetailSection title="Reset root password">
            <Stack gap="sm" align="flex-start">
              <Text size="sm">
                KMC generates a temporary password and requires a change at first login.
                This enables root login on the serial console and anywhere your existing
                SSH policy permits root passwords.
              </Text>
              <Button
                leftSection={<IconLock size={16} />}
                variant="default"
                disabled={!fresh || (!running && !stopped) || busy}
                onClick={() => setConfirm("reset-root")}
              >
                Reset root password
              </Button>
            </Stack>
          </DetailSection>
          <DetailSection title="Add SSH key">
            <Stack gap="sm">
              <Text size="sm">
                Add a public key to <Code>{guest}</Code> without removing existing keys or
                changing any passwords.
              </Text>
              <SshAccess access={ssh} />
              <Button
                w="fit-content"
                leftSection={<IconKey size={16} />}
                disabled={!fresh || (!running && !stopped) || !ssh.label || busy}
                onClick={() => setConfirm("add-key")}
              >
                Add SSH key
              </Button>
            </Stack>
          </DetailSection>
          <ConfirmActionModal
            opened={!!confirm}
            onClose={() => setConfirm(undefined)}
            onConfirm={submit}
            title={confirm === "add-key" ? "Add SSH key" : "Reset root password"}
            confirmColor="orange"
            confirmLabel={running ? "Shut down and recover" : "Apply recovery"}
            message={
              <>
                {running ? "Shut down" : "Update"} <strong>{vm.name}</strong> and{" "}
                {confirm === "add-key" ? (
                  <>
                    grant SSH access to <strong>{guest}</strong> with the selected key
                  </>
                ) : (
                  "replace the root password with a generated temporary password"
                )}
                ?{" "}
                {running
                  ? "The VM will restart on success."
                  : "The VM will remain stopped."}
              </>
            }
          />
        </>
      )}
    </Stack>
  );
}
