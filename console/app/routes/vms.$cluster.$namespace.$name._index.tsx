import { Button, Grid, Group, SimpleGrid, Stack, Text } from "@mantine/core";
import { IconBrandVscode, IconCode, IconExternalLink } from "@tabler/icons-react";
import { data } from "react-router";
import type { Route } from "./+types/vms.$cluster.$namespace.$name._index";
import {
  CopyableBlock,
  CopyableValue,
  CopyButton,
  DetailField,
  DetailSection,
} from "~/ui";
import {
  KMC_ANN_CODEX,
  KMC_ANN_REPO,
  KMC_ANN_WORKSPACE_PATH,
  KMC_RESOURCE_DEVBOX,
} from "~/lib/k8s/constants";
import { firstIpv4 } from "~/lib/ipam/cidr";
import { getConsoleSshUser } from "~/vms/console-ssh-key.server";
import { loadDevBoxAccess } from "~/devboxes/access.server";
import { useVmDetail } from "~/vms/vm-detail-shared";
import { MetricValue, usageLabels, useVmMetrics } from "~/vms/vm-metrics";
import { DEVBOX_TEMPLATES, type DevBoxTemplateId } from "~/devboxes/options";

import {
  checkoutGrant,
  githubAppConfig,
  installations,
  readGrant,
  repositories,
} from "~/devboxes/github-app.server";
import { boxKeyForSession } from "~/devboxes/identity.server";
import type { PickerResult } from "~/devboxes/github-picker";
import { formText } from "~/lib/form";
import { getRequestSession } from "~/lib/auth/middleware.server";
import { publicUrl } from "~/lib/auth/github.server";
import {
  describeGitGrant,
  registerGitGrant,
  revokeGitGrant,
} from "~/devboxes/git-broker.server";
import { publicKeyLine } from "~/ssh-keys/public-key.server";
import { prepareGit, setupOperation } from "~/devboxes/setup.server";
import { setupActions, sshAlias, sshConfig as configForHost } from "~/devboxes/codex";
import { CodexSetup, DesktopSetup, type SetupResult } from "~/devboxes/codex-setup";

export async function action({ request, params }: Route.ActionArgs) {
  const respond = (result: SetupResult | PickerResult) =>
    data(result, { headers: { "Cache-Control": "private, no-store" } });
  const user = getRequestSession()?.user;
  const owner = user?.githubId;
  if (
    !owner ||
    request.method !== "POST" ||
    request.headers.get("Origin") !== new URL(publicUrl()).origin
  )
    return respond({ error: "Sign in again to manage this Dev Box." });
  const form = await request.formData();
  const uid = formText(form, "uid");
  const operation = formText(form, "intent");
  const box = { ...params, uid };
  if (
    uid &&
    ["installations", "repositories", "checkout", "git-status", "git-revoke"].includes(
      operation,
    )
  ) {
    try {
      if (!(await boxKeyForSession(box, owner, uid)))
        return respond({ error: "Setup unavailable." });
      if (operation === "git-status")
        return respond({ active: await describeGitGrant(box, owner) });
      if (operation === "git-revoke") {
        await revokeGitGrant(box);
        return respond({ active: null });
      }
      const grant = readGrant(request);
      if (!githubAppConfig() || !grant || !("token" in grant))
        return respond({ error: "Reconnect GitHub to continue." });
      if (operation === "installations")
        return respond({ options: await installations(grant.token) });
      const installation = Number(formText(form, "installation"));
      if (operation === "repositories")
        return respond({ options: await repositories(grant.token, installation) });
      const checkout = await checkoutGrant(
        grant.token,
        installation,
        Number(formText(form, "repository")),
        formText(form, "write") === "true",
      );
      if (await describeGitGrant(box, owner))
        return respond({ error: "Disconnect the current repository first." });
      const publicKey = await prepareGit(box, owner);
      const registered = await registerGitGrant(box, user, checkout, publicKey);
      try {
        const checkedOut = await setupOperation(
          box,
          owner,
          "checkout",
          JSON.stringify(registered.config),
        );
        return respond({
          checkedOut,
          active: { repo: checkout.repo, write: checkout.write },
        });
      } catch {
        if (registered.uid) await revokeGitGrant(box, registered.uid);
        return respond({
          error:
            "Checkout failed. Check the GitHub App, HTTPS access to KMC from the VM, and disk space. Existing folders must match the GitHub remote.",
        });
      }
    } catch {
      if (operation === "git-status" || operation === "git-revoke")
        return respond({
          error:
            "Unable to manage repository access. Check your Dev Box ownership and try again.",
        });
      return respond({
        error:
          operation === "checkout"
            ? "Could not check out this repository. Verify permissions, SSH and available disk space. Existing folders must match the GitHub remote."
            : "Unable to list repositories. Reconnect GitHub and check the app installation.",
      });
    }
  }
  const intent = setupActions.find((action) => action === operation);
  if (!intent || !uid) return respond({ error: "Invalid setup request." });
  let input = "";
  if (intent === "pair") {
    try {
      input = publicKeyLine(formText(form, "publicKey")) + "\n";
    } catch {
      return respond({ error: "Choose a valid OpenSSH public key." });
    }
  }
  try {
    return respond({
      status: await setupOperation({ ...params, uid }, owner, intent, input),
    });
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes("another account") ||
        error.message.includes("Dev Box setup unavailable"))
    )
      return respond({
        error:
          "Only the creator of this Dev Box can manage setup. Sign in again if needed.",
      });
    return respond({
      error:
        "Unable to reach the setup service. Check the VM and SSH access, then retry.",
      retry: intent === "status",
    });
  }
}

export async function loader({ params, request }: Route.LoaderArgs) {
  const { cluster, namespace, name } = params;
  if (!cluster || !namespace || !name) {
    throw new Response("Missing path params", { status: 400 });
  }
  const access = await loadDevBoxAccess(cluster, namespace, name);
  const grant = readGrant(request);
  const github = githubAppConfig();
  return {
    github: github
      ? { slug: github.slug, connected: Boolean(grant && "token" in grant) }
      : null,
    access,
    sshUser: getConsoleSshUser(),
  };
}

/** Remote-SSH URI with user@host so no SSH config Host entry is required. */
function sshRemoteOpenUri(
  app: "vscode" | "cursor",
  user: string,
  host: string,
  folder: string,
): string {
  const path = folder.startsWith("/") ? folder : `/${folder}`;
  return `${app}://vscode-remote/ssh-remote+${user}@${host}${path}`;
}

function VmSummaryCards({ sshUser }: { sshUser: string }) {
  const { vm } = useVmDetail();
  const { data } = useVmMetrics("summary");
  const { cpu, memory } = usageLabels(data?.current ?? {});
  const ipv4 = vm.ipv4Address ?? firstIpv4(vm.allocatedIpv4?.split(","));

  return (
    <Grid gap="md" styles={{ col: { display: "grid" } }}>
      <Grid.Col span={{ base: 12, md: cpu || memory ? 5 : 12 }}>
        <DetailSection
          title="Connection Details"
          actions={
            <Text size="xs" c="dimmed">
              {ipv4 && !vm.ipv4Address ? "Allocated IPv4" : "IPv4"}
            </Text>
          }
        >
          {ipv4 ? (
            <Stack gap="xs">
              <Group gap="xs" wrap="nowrap">
                <Text size="lg" fw={600} ff="monospace">
                  {ipv4}
                </Text>
                <CopyButton value={ipv4} label="Copy IPv4 address" size="sm" />
              </Group>
              <CopyableValue value={`ssh ${sshUser}@${ipv4}`} label="Copy SSH command" />
            </Stack>
          ) : (
            <Text size="sm" c="dimmed">
              No address reported
            </Text>
          )}
        </DetailSection>
      </Grid.Col>
      {cpu && (
        <Grid.Col span="auto">
          <DetailSection title="CPU">
            <MetricValue value={cpu} />
          </DetailSection>
        </Grid.Col>
      )}
      {memory && (
        <Grid.Col span="auto">
          <DetailSection title="Memory">
            <MetricValue value={memory} />
          </DetailSection>
        </Grid.Col>
      )}
    </Grid>
  );
}

export default function VmOverviewTab({ loaderData }: Route.ComponentProps) {
  const { vm } = useVmDetail();
  const { access, sshUser } = loaderData;
  const isDevBox = vm.resource === KMC_RESOURCE_DEVBOX;
  const template = vm.template as DevBoxTemplateId | undefined;
  const codeServer = template ? DEVBOX_TEMPLATES[template]?.codeServer === true : false;
  const workspace =
    vm.annotations?.[KMC_ANN_WORKSPACE_PATH]?.trim() || `/home/${sshUser}`;
  const network = isDevBox ? vm.annotations[KMC_ANN_CODEX] : undefined;
  const hostAlias = isDevBox && vm.uid ? sshAlias(vm.name, vm.uid) : `kmc-${vm.name}`;
  const accessIp = access.accessIpv4;

  const sshConfig = accessIp ? configForHost(hostAlias, accessIp, sshUser) : "";
  const vscodeUri = accessIp
    ? sshRemoteOpenUri("vscode", sshUser, accessIp, workspace)
    : "";
  const cursorUri = accessIp
    ? sshRemoteOpenUri("cursor", sshUser, accessIp, workspace)
    : "";

  const ideHost = codeServer ? access.ideHost : undefined;
  const ideUrl = ideHost && access.envoyConfigured ? `https://${ideHost}` : undefined;

  return (
    <Stack gap="md">
      <VmSummaryCards sshUser={sshUser} />
      {network && vm.uid ? (
        <CodexSetup
          key={vm.uid}
          uid={vm.uid}
          github={loaderData.github}
          alias={hostAlias}
          user={sshUser}
          personal={network === "personal"}
          vip={accessIp}
          ready={vm.ready}
          stopped={vm.status === "Stopped" || vm.status === "Paused"}
          repo={vm.annotations[KMC_ANN_REPO]}
        />
      ) : isDevBox && accessIp ? (
        <DetailSection title="Open an existing Codex project">
          <DesktopSetup
            user={sshUser}
            alias={hostAlias}
            address={accessIp}
            workspace={workspace}
          />
        </DetailSection>
      ) : null}
      {codeServer ? (
        <DetailSection title="Browser IDE">
          {ideUrl ? (
            <Stack gap="sm">
              <Text size="sm" c="dimmed">
                Opens in the browser. You’ll sign in with your KCloud account.
              </Text>
              <Group gap="sm">
                <Button
                  component="a"
                  href={ideUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  variant="filled"
                  leftSection={<IconExternalLink size={16} />}
                >
                  Open in browser
                </Button>
              </Group>
              <DetailField label="URL" value={<CopyableValue value={ideUrl} />} />
            </Stack>
          ) : (
            <Text size="sm" c="dimmed">
              Browser IDE isn’t published on this cluster.
            </Text>
          )}
        </DetailSection>
      ) : null}

      {network !== "personal" && (isDevBox || accessIp) ? (
        <DetailSection title="Tailscale">
          <Stack gap="sm">
            <Text size="sm" c="dimmed">
              Connect to KCloud Tailscale, then open the workspace in your editor.
            </Text>
            {accessIp ? (
              <>
                <Text size="xs" c="dimmed">
                  Opens {workspace}
                </Text>
                <Group gap="sm">
                  <Button
                    component="a"
                    href={vscodeUri}
                    variant="filled"
                    leftSection={<IconBrandVscode size={16} />}
                  >
                    Open in VS Code
                  </Button>
                  <Button
                    component="a"
                    href={cursorUri}
                    variant="filled"
                    leftSection={<IconCode size={16} />}
                  >
                    Open in Cursor
                  </Button>
                </Group>
                <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
                  <DetailField
                    label="SSH"
                    value={<CopyableValue value={`ssh ${sshUser}@${accessIp}`} />}
                  />
                  <DetailField
                    label="Address"
                    value={<CopyableValue value={accessIp} />}
                  />
                </SimpleGrid>
              </>
            ) : (
              <Text size="sm" c="dimmed">
                SSH address isn’t ready yet.
              </Text>
            )}
          </Stack>
        </DetailSection>
      ) : null}

      {!isDevBox && accessIp ? (
        <DetailSection title="SSH config">
          <Stack gap="sm">
            <Text size="sm" c="dimmed">
              Optional. Add this if you want a named host in your SSH config.
            </Text>
            <CopyableBlock value={sshConfig} />
          </Stack>
        </DetailSection>
      ) : null}
    </Stack>
  );
}
