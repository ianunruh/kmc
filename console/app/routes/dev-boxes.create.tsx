import {
  Alert,
  Group,
  SegmentedControl,
  Select,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { useForm } from "@mantine/form";
import { useEffect } from "react";
import { redirect, useSubmit } from "react-router";
import type { Route } from "./+types/dev-boxes.create";
import { pageTitle } from "~/lib/brand";
import { createDevBox } from "~/devboxes/devboxes.server";
import {
  DEVBOX_TEMPLATES,
  DEFAULT_DEVBOX_DISK_SIZE,
  preferredDevBoxInstanceType,
  isDevBoxTemplateId,
  templateSelectData,
} from "~/devboxes/options";
import { githubAppConfig } from "~/devboxes/github-app.server";
import { formText } from "~/lib/form";
import { notifyActionError } from "~/lib/action-feedback";
import { logServerError } from "~/lib/errors";
import { validateDns1123Label, vmTabPath } from "~/lib/format";
import { getClusterDevboxConfig } from "~/lib/k8s/cluster-config.server";
import { tracedLoader } from "~/lib/request-traces.server";
import { loadLaunchContext, resolveLaunchKey } from "~/launch/launch.server";
import { LaunchPage, MachineName } from "~/launch/launch-page";
import { Placement, MachineSize, RootDisk, useMachineSettings } from "~/launch/settings";
import { GithubSignIn, useLaunchKey } from "~/launch/ssh-access";

export function meta(_args: Route.MetaArgs) {
  return [{ title: pageTitle("Create Dev Box") }];
}

export const loader = tracedLoader(async ({ request }: Route.LoaderArgs) => {
  const launch = await loadLaunchContext(request);
  return {
    ...launch,
    githubApp: Boolean(githubAppConfig()),
    kcloud: launch.clusters
      .filter(
        (c) => c.reachable && getClusterDevboxConfig(c.id)?.metallb?.addressPool?.trim(),
      )
      .map((c) => c.id),
  };
});

export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();
  const cluster = formText(form, "cluster").trim();
  const namespace = formText(form, "namespace").trim();
  const name = formText(form, "name").trim();
  const template = formText(form, "template").trim();
  const instanceType = formText(form, "instanceType").trim();
  const diskSize = formText(form, "diskSize").trim();
  const storageClass = formText(form, "storageClass").trim() || undefined;
  const setup = formText(form, "setup", "codex");
  const network = formText(form, "network", "kcloud");
  if (setup !== "codex" && setup !== "standard")
    return { error: "Choose a Dev Box type." };
  if (network !== "personal" && network !== "kcloud")
    return { error: "Choose a network." };
  const repoUrl = formText(form, "repoUrl").trim() || undefined;

  const nameErr = validateDns1123Label(name);
  if (nameErr) return { error: `Name: ${nameErr}` };
  if (!cluster) return { error: "cluster is required" };
  if (!namespace) return { error: "namespace is required" };
  if (!isDevBoxTemplateId(template)) {
    return { error: "template must be ubuntu, ubuntu-docker, or ubuntu-docker-code" };
  }

  const ssh = await resolveLaunchKey(form, setup === "codex");
  if ("error" in ssh) return { error: ssh.error };

  try {
    const created = await createDevBox({
      cluster,
      namespace,
      name,
      template,
      codexNetwork: setup === "codex" ? network : undefined,
      instanceType: instanceType || undefined,
      diskSize: diskSize || undefined,
      storageClass,
      sshPublicKey: ssh.key,
      repoUrl,
    });
    return redirect(vmTabPath(created, "access"));
  } catch (err) {
    return {
      error: logServerError("devbox.create", err, { cluster, namespace, name }),
    };
  }
}

export default function CreateDevBoxPage({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  const submit = useSubmit();
  const settings = useMachineSettings(
    loaderData,
    DEFAULT_DEVBOX_DISK_SIZE,
    preferredDevBoxInstanceType,
  );
  const form = useForm({
    initialValues: {
      name: loaderData.suggestedName,
      template: "ubuntu-docker",
      codex: true,
      network: "kcloud",
      repoUrl: "",
    },
    validate: { name: validateDns1123Label },
  });
  const { name, template, codex, network, repoUrl } = form.values;
  const access = useLaunchKey(loaderData.access, codex);
  const { cluster, namespace, instanceType, diskSize, storageClass } = settings;
  const canKCloud = loaderData.kcloud.includes(cluster);
  const personal = codex && network === "personal";
  const needsLogin = codex && !loaderData.access.verified;
  const selected =
    DEVBOX_TEMPLATES[isDevBoxTemplateId(template) ? template : "ubuntu-docker"];
  const blocker =
    settings.issue ??
    (needsLogin
      ? "Sign in or choose Standard to continue."
      : codex && !personal && !canKCloud
        ? "Choose My Tailscale or a cluster with a KCloud SSH pool."
        : !instanceType
          ? "This cluster has no instance types. Choose another cluster in Basics."
          : !diskSize.trim()
            ? "Enter a disk size in Resources."
            : undefined);
  useEffect(() => {
    if (actionData?.error) notifyActionError("Create failed", actionData.error);
  }, [actionData]);
  const onSubmit = form.onSubmit(() => {
    void submit(
      {
        cluster,
        namespace,
        name,
        template,
        setup: codex ? "codex" : "standard",
        network,
        instanceType,
        diskSize,
        storageClass,
        ...access.fields,
        repoUrl,
      },
      { method: "post" },
    );
  });
  return (
    <LaunchPage
      title="Create Dev Box"
      description="Set up a personal development environment on Ubuntu."
      access={access}
      onSubmit={onSubmit}
      submitLabel="Create Dev Box"
      error={actionData?.error}
      blocker={blocker}
      after={
        codex
          ? "Finish sign-in and connect desktop Codex from the Access tab."
          : "Open the Access tab for SSH and editor connection details."
      }
      summary={[
        ["Environment", codex ? "Codex · " + selected.name : selected.name],
        ["Placement", settings.location],
        ["Compute", settings.instanceLabel ?? "Pending"],
        ["Root disk", settings.diskLabel],
        ["Network", personal ? "My Tailscale" : "KCloud Tailscale"],
        [
          "On boot",
          repoUrl.trim() ? "Start and clone repository" : "Start automatically",
        ],
      ]}
      resources={
        <>
          <MachineSize settings={settings} />
          <RootDisk settings={settings} />
        </>
      }
      customizeDescription="Template and public Git repository"
      customize={
        <>
          <Select
            label="Template"
            data={templateSelectData().filter(
              (t) => !codex || !DEVBOX_TEMPLATES[t.value].codeServer,
            )}
            value={template}
            allowDeselect={false}
            description={selected.description}
            onChange={(v) => form.setFieldValue("template", v ?? "ubuntu-docker")}
          />
          <TextInput
            label="Public Git repository"
            description="Optional. Clone a public HTTPS repository into ~/src on first boot."
            placeholder="https://github.com/org/repo"
            {...form.getInputProps("repoUrl")}
          />
        </>
      }
    >
      <MachineName
        value={name}
        onChange={(v) => form.setFieldValue("name", v)}
        error={form.errors.name}
      />
      <Placement settings={settings} />
      <Stack gap={6}>
        <Text size="sm" fw={550}>
          Environment
        </Text>
        <SegmentedControl
          fullWidth
          aria-label="Environment"
          value={codex ? "codex" : "standard"}
          data={[
            { label: "Codex", value: "codex" },
            { label: "Standard", value: "standard" },
          ]}
          onChange={(value) => {
            form.setFieldValue("codex", value === "codex");
            if (value === "codex" && selected.codeServer)
              form.setFieldValue("template", "ubuntu-docker");
          }}
        />
        <Text size="xs" c="dimmed">
          {codex
            ? "Install Codex on first boot and sign in from your browser."
            : "Connect with SSH or an editor. Choose a browser IDE template in Customize."}
          {codex &&
            loaderData.githubApp &&
            " Choose a private GitHub repository after creation."}
        </Text>
      </Stack>
      {needsLogin && (
        <Alert color="yellow">
          <Group gap="xs">
            <Text size="sm">Link your GitHub account to manage Codex setup.</Text>
            <GithubSignIn canSignIn={loaderData.access.canSignIn} />
          </Group>
        </Alert>
      )}
      {codex && (
        <Select
          label="Connect through"
          allowDeselect={false}
          value={network}
          onChange={(v) => form.setFieldValue("network", v ?? "kcloud")}
          data={[
            { value: "kcloud", label: "KCloud Tailscale" },
            { value: "personal", label: "My Tailscale" },
          ]}
          description={
            personal
              ? "Approve this box on your own tailnet from Access after boot."
              : "Use the cluster’s private SSH address on KCloud."
          }
        />
      )}
    </LaunchPage>
  );
}
