import { Alert, Anchor, Badge, Button, Divider, Group, Stack, Text } from "@mantine/core";
import { IconExternalLink, IconRefresh } from "@tabler/icons-react";
import { PublicKeyInput } from "~/ssh-keys/public-key-input";
import { GitHubPicker } from "./github-picker";
import { useEffect, useState, type ReactNode } from "react";
import { useFetcher } from "react-router";
import { useActivityRefresh, useRefresh } from "~/lib/refresh";
import {
  CopyableBlock,
  CopyableValue,
  CopyButton,
  DetailField,
  DetailSection,
  RevealableValue,
} from "~/ui";
import {
  codexLink,
  pairingPrompt,
  sshConfig,
  type SetupAction,
  type SetupStatus,
} from "./codex";

export type SetupResult = { status?: SetupStatus; error?: string; retry?: boolean };

export type BoxConnection = {
  address?: string;
  workspace?: string;
  tailscaleSetup?: ReactNode;
};

export function DesktopSetup({
  alias,
  address,
  user,
  workspace,
  personal = false,
  status,
  children,
}: {
  alias: string;
  address?: string;
  user: string;
  workspace: string;
  personal?: boolean;
  status?: SetupStatus;
  children?: ReactNode;
}) {
  const config = address ? sshConfig(alias, address, user) : "";
  const prompt =
    address && pairingPrompt({ alias, address, user, workspace, personal, status });
  const paired = !status || status.keyFingerprints.length > 0;
  return (
    <Stack gap="sm">
      {prompt && (
        <>
          <Text size="sm" c="dimmed">
            Open a local Codex chat to match your SSH key and save this host.
            {paired
              ? " If the host is already saved, add it to Codex."
              : " When prompted, authorize your public key in Advanced setup."}
          </Text>
          <Group gap="xs">
            <Button
              component="a"
              href={"codex://new?prompt=" + encodeURIComponent(prompt)}
              variant="light"
              size="sm"
              rightSection={<IconExternalLink size={15} />}
            >
              Set up on this computer
            </Button>
            <CopyButton value={prompt} label="Copy setup prompt" size="md" />
            {paired && (
              <Button
                component="a"
                href={codexLink(alias)}
                variant="default"
                size="sm"
                rightSection={<IconExternalLink size={15} />}
              >
                Add to Codex
              </Button>
            )}
          </Group>
        </>
      )}
      <details className="vm-disclosure">
        <summary>
          {status
            ? "Advanced setup"
            : config
              ? "SSH config and setup details"
              : "GitHub repository"}
        </summary>
        <Stack gap="md">
          {children}
          {config && (
            <>
              <Group justify="space-between" gap="sm">
                <Text size="sm" fw={600}>
                  SSH config
                </Text>
                <Button
                  component="a"
                  download="config"
                  href={
                    "data:text/plain;charset=utf-8," + encodeURIComponent(config + "\n")
                  }
                  size="xs"
                  variant="subtle"
                >
                  Download SSH config
                </Button>
              </Group>
              <CopyableBlock value={config} label="Copy SSH config" />
              <Text size="xs" c="dimmed">
                Add this entry to ~/.ssh/config. Keep existing entries and stop if the
                server fingerprint differs.
              </Text>
              {status && (
                <DetailField
                  label="Server fingerprint"
                  value={<CopyableValue value={status.hostFingerprint} />}
                />
              )}
              {status?.keyFingerprints.map((key) => (
                <DetailField
                  key={key}
                  label="Authorized key fingerprint"
                  value={<CopyableValue value={key} />}
                />
              ))}
              <Text size="sm">
                After saving the alias, enable <strong>{alias}</strong> in Settings →
                Connections → SSH and select the remote folder.
              </Text>
              <DetailField
                label="Remote folder"
                value={<CopyableValue value={workspace} />}
              />
            </>
          )}
        </Stack>
      </details>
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
  workspace,
  renderOverview,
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
  workspace: string;
  renderOverview: (connection: BoxConnection) => ReactNode;
}) {
  const { submit, state, data, formData } = useFetcher<SetupResult>();
  const { enabled, isRefreshing, refreshNow } = useRefresh();
  const [key, setKey] = useState("");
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
  const refreshVm = !ready || (!personal && !vip && data && !waiting);
  useActivityRefresh(!stopped && refreshVm ? 6 : null);

  // The guest status check is a separate request. Always load it once.
  useEffect(() => {
    if (busy || stopped || isRefreshing || !ready || (data && (!enabled || !waiting)))
      return;
    const poll = () => {
      if (document.hidden || !navigator.onLine) return;
      void submit(
        { uid, intent: "status" },
        { method: "post", defaultShouldRevalidate: false },
      );
    };
    const timer = window.setTimeout(poll, data ? 4000 : 0);
    document.addEventListener("visibilitychange", poll);
    window.addEventListener("online", poll);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", poll);
      window.removeEventListener("online", poll);
    };
  }, [busy, ready, stopped, isRefreshing, data, enabled, waiting, submit, uid]);

  const address = personal
    ? status?.network === "Running"
      ? (status.ip ?? status.dns)
      : undefined
    : vip;
  const folder = status?.workspace ?? workspace;
  const needsInstall =
    status && (!status.version || (personal && status.network === "Installing"));
  const tailscaleSetup =
    personal &&
    status &&
    !address &&
    (status.network === "NeedsMachineAuth" || status.network === "Starting" ? (
      <Text size="sm" c="dimmed">
        {status.network === "NeedsMachineAuth"
          ? "Waiting for device approval in Tailscale."
          : "Starting Tailscale…"}
      </Text>
    ) : (
      <Stack gap="xs" align="flex-start">
        <Text size="sm" c="dimmed">
          This VM will join your tailnet as a device. Your tailnet policy controls access
          to other devices. Connect your computer to the same network.
        </Text>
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
      </Stack>
    ));

  return (
    <Stack gap="md">
      {renderOverview({ address, workspace: folder, tailscaleSetup })}
      <DetailSection
        title="Connect to Codex"
        actions={
          <Group gap="xs">
            {status?.signedIn && (
              <Badge variant="light" color="teal">
                Signed in
              </Badge>
            )}
            <Button
              size="xs"
              variant="subtle"
              leftSection={<IconRefresh size={14} />}
              loading={pending("status")}
              disabled={busy || stopped}
              onClick={() => (ready ? send("status") : refreshNow())}
            >
              Check again
            </Button>
          </Group>
        }
      >
        <Stack gap="sm">
          {(!ready || !data) && (
            <Text size="sm" c="dimmed">
              {stopped
                ? "Start the box to resume setup."
                : ready
                  ? "Checking Codex setup…"
                  : "Waiting for the VM and SSH service to start…"}
            </Text>
          )}
          {ready && data?.error && (
            <Alert color={data.retry ? "blue" : "red"}>{data.error}</Alert>
          )}
          {status && (
            <>
              {status.installing ? (
                <Text size="sm" c="dimmed">
                  Installing tools…
                </Text>
              ) : needsInstall ? (
                <Group gap="sm">
                  <Text size="sm">
                    {!status.version
                      ? "Installation incomplete"
                      : "Tailscale setup incomplete"}
                  </Text>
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
              ) : (
                !status.signedIn &&
                (status.loginPending ? (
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
                ) : (
                  <Group gap="sm">
                    <Button
                      size="sm"
                      variant="filled"
                      loading={pending("sign-in")}
                      disabled={busy}
                      onClick={() => send("sign-in")}
                    >
                      Sign in on this box
                    </Button>
                    <Text size="xs" c="dimmed">
                      Enable device code login in ChatGPT security settings or ask your
                      workspace administrator.
                    </Text>
                  </Group>
                ))
              )}
            </>
          )}
          {(status || github) && (
            <DesktopSetup
              alias={alias}
              user={user}
              address={status ? address : undefined}
              personal={personal}
              status={status}
              workspace={folder}
            >
              {status && (
                <Stack gap="xs">
                  <PublicKeyInput
                    label="Authorize public key"
                    description="Paste the public key from the computer you want to authorize."
                    value={key}
                    onChange={setKey}
                  />
                  <Button
                    size="xs"
                    variant="light"
                    style={{ alignSelf: "flex-start" }}
                    disabled={!key.trim() || busy}
                    loading={pending("pair")}
                    onClick={() => {
                      send("pair");
                      setKey("");
                    }}
                  >
                    Authorize public key
                  </Button>
                </Stack>
              )}
              {github && (
                <>
                  {status && <Divider />}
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
                  {repo && !status.github && (
                    <DetailField
                      label={status.workspace ? "Checked out" : "Waiting for checkout"}
                      value={repo}
                    />
                  )}
                  {status.version && (
                    <DetailField label="Installed version" value={status.version} />
                  )}
                  {personal && address && (
                    <Group gap="xs">
                      {status.dns && status.ip && (
                        <CopyableValue
                          value={status.dns}
                          label="Copy Tailscale DNS name"
                        />
                      )}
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
                        {confirmLogout ? "Confirm disconnect" : "Disconnect Tailscale"}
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
                  {address && <Divider />}
                </>
              )}
            </DesktopSetup>
          )}
        </Stack>
      </DetailSection>
    </Stack>
  );
}
