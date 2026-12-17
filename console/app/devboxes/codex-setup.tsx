import { Alert, Anchor, Badge, Button, Divider, Group, Stack, Text } from "@mantine/core";
import { IconExternalLink, IconRefresh } from "@tabler/icons-react";
import { PublicKeyInput } from "~/ssh-keys/public-key-input";
import { GitHubPicker } from "./github-picker";
import { useEffect, useState } from "react";
import { useFetcher, useRevalidator } from "react-router";
import {
  CopyableBlock,
  CopyableValue,
  DetailField,
  DetailSection,
  RevealableValue,
} from "~/ui";
import {
  codexLink,
  pairingLink,
  sshConfig,
  type SetupAction,
  type SetupStatus,
} from "./codex";

export type SetupResult = { status?: SetupStatus; error?: string; retry?: boolean };

export function DesktopSetup({
  alias,
  address,
  user,
  workspace,
  status,
}: {
  alias: string;
  address?: string;
  user: string;
  workspace?: string;
  status?: SetupStatus;
}) {
  const config = address ? sshConfig(alias, address, user) : "";
  const paired = !status || status.keyFingerprints.length > 0;
  return (
    <Stack gap="sm">
      <Text size="sm" fw={600}>
        This computer
      </Text>
      <Text size="sm" c="dimmed">
        Use a local Codex chat to match or create a laptop key and save the SSH alias.
        Review the changes before approving them.
      </Text>
      <Group gap="xs">
        <Button component="a" href={pairingLink} variant="default" size="xs">
          Set up this computer
        </Button>
        {config && (
          <Button
            component="a"
            download="config"
            href={"data:text/plain;charset=utf-8," + encodeURIComponent(config + "\n")}
            size="xs"
            variant="subtle"
          >
            Download SSH config
          </Button>
        )}
      </Group>
      {config && (
        <>
          <CopyableBlock value={config} label="Copy SSH config" />
          <Text size="xs" c="dimmed">
            Add this entry to ~/.ssh/config. Keep any existing entries and stop if the
            server fingerprint differs.
          </Text>
        </>
      )}
      {status && (
        <>
          <DetailField
            label="Server fingerprint"
            value={<CopyableValue value={status.hostFingerprint} />}
          />
          {status.keyFingerprints.map((key) => (
            <DetailField
              key={key}
              label="Laptop key fingerprint"
              value={<CopyableValue value={key} />}
            />
          ))}
        </>
      )}
      {paired && config && (
        <>
          <Divider />
          <Text size="sm">
            After saving the alias, enable <strong>{alias}</strong> in Settings →
            Connections → SSH and select the remote folder.
          </Text>
          {workspace && (
            <DetailField
              label="Remote folder"
              value={<CopyableValue value={workspace} />}
            />
          )}
          <Group>
            <Button
              component="a"
              href={codexLink(alias)}
              rightSection={<IconExternalLink size={15} />}
            >
              Add to Codex
            </Button>
          </Group>
        </>
      )}
    </Stack>
  );
}

export function CodexSetup({
  uid,
  github,
  alias,
  user,
  personal,
  vip,
  ready,
  stopped,
  repo,
}: {
  uid: string;
  github: { slug: string; connected: boolean } | null;
  alias: string;
  user: string;
  personal: boolean;
  vip?: string;
  ready: boolean;
  stopped: boolean;
  repo?: string;
}) {
  const { submit, state, data, formData } = useFetcher<SetupResult>();
  const { revalidate, state: refreshState } = useRevalidator();
  const [key, setKey] = useState("");
  const [addingKey, setAddingKey] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const status = ready ? data?.status : undefined;
  const busy = state !== "idle";
  const pending = (intent: SetupAction) => busy && formData?.get("intent") === intent;
  const send = (intent: SetupAction) => {
    void submit(
      { uid, intent, ...(intent === "pair" ? { publicKey: key } : {}) },
      { method: "post", defaultShouldRevalidate: false },
    );
  };
  const waiting = !!(
    status?.installing ||
    status?.loginPending ||
    status?.tailPending ||
    status?.network === "Starting" ||
    status?.network === "NeedsMachineAuth" ||
    data?.retry
  );
  useEffect(() => {
    if (busy || stopped || refreshState !== "idle") return;
    const refreshVm = !ready || (!personal && !vip && data && !waiting);
    if (!refreshVm && data && !waiting) return;
    const poll = () => {
      if (document.hidden) return;
      if (refreshVm) void revalidate();
      else
        void submit(
          { uid, intent: "status" },
          { method: "post", defaultShouldRevalidate: false },
        );
    };
    const timer = window.setTimeout(poll, refreshVm ? 6000 : data ? 4000 : 0);
    document.addEventListener("visibilitychange", poll);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [
    busy,
    ready,
    stopped,
    refreshState,
    data,
    waiting,
    personal,
    vip,
    revalidate,
    submit,
    uid,
  ]);

  const address = personal ? (status?.ip ?? status?.dns) : vip;
  const needsTailscale = personal && status?.network === "Installing";
  const needsInstall = status && (!status.version || needsTailscale);
  const paused = stopped
    ? "Start the box to resume setup."
    : "Waiting for the VM and SSH service to start…";
  return (
    <DetailSection
      title="Connect to Codex"
      actions={
        <Button
          size="xs"
          variant="subtle"
          leftSection={<IconRefresh size={14} />}
          loading={pending("status")}
          disabled={busy || stopped}
          onClick={() => (ready ? send("status") : void revalidate())}
        >
          Check again
        </Button>
      }
    >
      <Stack gap="md">
        {!ready || !data ? (
          <Text size="sm" c="dimmed">
            {paused}
          </Text>
        ) : null}
        {ready && data?.error && (
          <Alert color={data.retry ? "blue" : "red"}>{data.error}</Alert>
        )}
        {status && (
          <>
            <Group justify="space-between">
              <Text size="sm" fw={600}>
                Dev Box
              </Text>
              <Badge
                variant="light"
                color={status.installing ? "blue" : needsInstall ? "orange" : "teal"}
              >
                {status.installing
                  ? "Installing tools"
                  : !status.version
                    ? "Installation incomplete"
                    : needsTailscale
                      ? "Tailscale setup incomplete"
                      : status.version}
              </Badge>
            </Group>
            {needsInstall && !status.installing && (
              <Group>
                <Button
                  size="xs"
                  variant="light"
                  loading={pending("retry")}
                  disabled={busy}
                  onClick={() => send("retry")}
                >
                  Retry installation
                </Button>
              </Group>
            )}
            {repo && !status.github && (
              <DetailField
                label={status.workspace ? "Checked out" : "Waiting for checkout"}
                value={repo}
              />
            )}
          </>
        )}
        {github && (
          <>
            <Divider />
            <GitHubPicker
              uid={uid}
              {...github}
              ready={!!status && !status.installing}
              onReady={() => send("status")}
            />
          </>
        )}
        {status && (
          <>
            <Divider />
            <Stack gap="xs">
              <Group justify="space-between">
                <Text size="sm" fw={600}>
                  {personal ? "My Tailscale" : "KCloud Tailscale"}
                </Text>
                <Badge variant="light" color={address ? "teal" : "gray"}>
                  {address
                    ? "Address assigned"
                    : status.network === "NeedsMachineAuth"
                      ? "Waiting for approval"
                      : personal
                        ? "Not connected"
                        : "Waiting for address"}
                </Badge>
              </Group>
              {address && <CopyableValue value={address} />}
              {personal && status.dns && status.ip && (
                <CopyableValue value={status.dns} />
              )}
              {personal && !address && status.network !== "NeedsMachineAuth" && (
                <>
                  <Text size="sm" c="dimmed">
                    This VM will join your tailnet as a device. Its access to other
                    devices depends on your tailnet policy. Connect your laptop to the
                    same network.
                  </Text>
                  <Group>
                    {status.loginUrl ? (
                      <Button
                        component="a"
                        target="_blank"
                        rel="noopener noreferrer"
                        href={status.loginUrl}
                        size="xs"
                      >
                        Continue to Tailscale
                      </Button>
                    ) : (
                      <Button
                        variant="light"
                        size="xs"
                        disabled={busy || status.installing || needsInstall}
                        loading={pending("connect") || status.tailPending}
                        onClick={() => send("connect")}
                      >
                        Connect Tailscale
                      </Button>
                    )}
                  </Group>
                </>
              )}
              {personal && address && (
                <Group gap="xs">
                  <Button
                    variant="subtle"
                    size="xs"
                    color="red"
                    disabled={busy}
                    onClick={() => {
                      if (confirmLogout) send("disconnect");
                      setConfirmLogout(!confirmLogout);
                    }}
                  >
                    {confirmLogout ? "Confirm disconnect" : "Disconnect"}
                  </Button>
                  {confirmLogout && (
                    <Button
                      size="xs"
                      variant="default"
                      onClick={() => setConfirmLogout(false)}
                    >
                      Cancel
                    </Button>
                  )}
                </Group>
              )}
            </Stack>
            <Divider />
            <Group justify="space-between">
              <Text size="sm" fw={600}>
                Codex account
              </Text>
              {status.signedIn ? (
                <Badge color="teal" variant="light">
                  Signed in
                </Badge>
              ) : (
                <Button
                  size="xs"
                  variant="light"
                  loading={pending("sign-in")}
                  disabled={busy || !status.version || status.loginPending}
                  onClick={() => send("sign-in")}
                >
                  Sign in on this box
                </Button>
              )}
            </Group>
            {!status.signedIn && status.loginPending && (
              <Alert title="Complete sign-in on your own account">
                {status.code ? (
                  <Stack gap="xs">
                    <Text size="sm">
                      Copy the one-time code and enter it on the{" "}
                      <Anchor
                        target="_blank"
                        rel="noopener noreferrer"
                        href="https://auth.openai.com/codex/device"
                      >
                        OpenAI sign-in page
                      </Anchor>
                      . Never share it in chat.
                    </Text>
                    <RevealableValue value={status.code} />
                  </Stack>
                ) : (
                  "Requesting a code…"
                )}
              </Alert>
            )}
            {!status.signedIn && !status.loginPending && (
              <Text size="xs" c="dimmed">
                Device code login must be enabled in ChatGPT security settings or by your
                workspace administrator.
              </Text>
            )}
            <Divider />
            <DesktopSetup
              alias={alias}
              user={user}
              address={address}
              status={status}
              workspace={status.workspace ?? "/home/" + user}
            />
            {status.keyFingerprints.length > 0 && (
              <Group>
                <Button
                  size="xs"
                  variant="subtle"
                  onClick={() => setAddingKey(!addingKey)}
                >
                  {addingKey ? "Cancel" : "Pair another computer"}
                </Button>
              </Group>
            )}
            {(!status.keyFingerprints.length || addingKey) && (
              <Stack gap="xs">
                <PublicKeyInput
                  label="Pair this computer"
                  description="Paste only the public key from the laptop you want to authorize."
                  value={key}
                  onChange={setKey}
                />
                <Group>
                  <Button
                    size="xs"
                    variant="light"
                    disabled={!key.trim() || busy}
                    loading={pending("pair")}
                    onClick={() => {
                      send("pair");
                      setAddingKey(false);
                      setKey("");
                    }}
                  >
                    Authorize public key
                  </Button>
                </Group>
              </Stack>
            )}
          </>
        )}
      </Stack>
    </DetailSection>
  );
}
