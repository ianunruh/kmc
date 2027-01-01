import { Stack } from "@mantine/core";
import { DetailSection } from "~/ui";
import { data } from "react-router";
import type { Route } from "./+types/vms.$cluster.$namespace.$name._index";
import {
  KMC_ANN_CODEX,
  KMC_ANN_REPO,
  KMC_ANN_WORKSPACE_PATH,
  KMC_RESOURCE_DEVBOX,
} from "~/lib/k8s/constants";
import { getConsoleSshUser } from "~/vms/console-ssh-key.server";
import { loadDevBoxAccess } from "~/devboxes/access.server";
import { loadVmDnsConnections } from "~/vms/dns.server";
import { useVmDetail } from "~/vms/vm-detail-shared";
import { vmActivitySeconds } from "~/vms/conditions";
import { useActivityRefresh } from "~/lib/refresh";
import { VmOverview } from "~/vms/vm-overview";
import "~/vms/vm-overview.css";
import { loadDetailVm } from "~/vms/vms.server";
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
import { setupActions, sshAlias } from "~/devboxes/codex";
import {
  CodexSetup,
  DesktopSetup,
  type SetupResult,
  type BoxConnection,
} from "~/devboxes/codex-setup";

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

export async function loader({ params, request, context }: Route.LoaderArgs) {
  const { cluster, namespace, name } = params;
  if (!cluster || !namespace || !name) {
    throw new Response("Missing path params", { status: 400 });
  }
  const [access, dns] = await Promise.all([
    loadDevBoxAccess(cluster, namespace, name),
    loadDetailVm(context, params).then(loadVmDnsConnections),
  ]);
  const grant = readGrant(request);
  const github = githubAppConfig();
  return {
    github: github
      ? { slug: github.slug, connected: Boolean(grant && "token" in grant) }
      : null,
    access,
    dns,
    sshUser: getConsoleSshUser(),
  };
}

export default function VmOverviewTab({ loaderData }: Route.ComponentProps) {
  const { vm } = useVmDetail();
  useActivityRefresh(vmActivitySeconds([vm]));
  const { access, dns, sshUser } = loaderData;
  const isDevBox = vm.resource === KMC_RESOURCE_DEVBOX;
  const template = vm.template as DevBoxTemplateId | undefined;
  const codeServer = template ? DEVBOX_TEMPLATES[template]?.codeServer === true : false;
  const workspace =
    vm.annotations?.[KMC_ANN_WORKSPACE_PATH]?.trim() || `/home/${sshUser}`;
  const network = isDevBox ? vm.annotations[KMC_ANN_CODEX] : undefined;
  const hostAlias = isDevBox && vm.uid ? sshAlias(vm.name, vm.uid) : `kmc-${vm.name}`;
  const accessIp = access.accessIpv4;

  const personal = network === "personal";
  function renderOverview(connection: BoxConnection) {
    return (
      <VmOverview
        address={connection.address}
        bindings={dns && dns.vmUid === vm.uid ? dns.bindings : []}
        workspace={connection.workspace ?? workspace}
        tailscaleSetup={connection.tailscaleSetup}
        user={sshUser}
        alias={hostAlias}
        personal={personal}
        devBox={isDevBox}
        browserIde={codeServer}
        ideUrl={
          access.ideHost && access.envoyConfigured
            ? `https://${access.ideHost}`
            : undefined
        }
      />
    );
  }

  if (network && vm.uid) {
    return (
      <CodexSetup
        key={vm.uid}
        uid={vm.uid}
        github={loaderData.github}
        alias={hostAlias}
        user={sshUser}
        personal={personal}
        vip={accessIp}
        ready={vm.ready}
        stopped={vm.status === "Stopped" || vm.status === "Paused"}
        repo={vm.annotations[KMC_ANN_REPO]}
        workspace={workspace}
        renderOverview={renderOverview}
      />
    );
  }

  const address = personal ? undefined : accessIp;
  return (
    <Stack gap="md">
      {renderOverview({ address })}
      {isDevBox && address && (
        <DetailSection title="Connect to Codex">
          <DesktopSetup
            user={sshUser}
            alias={hostAlias}
            address={address}
            workspace={workspace}
          />
        </DetailSection>
      )}
    </Stack>
  );
}
