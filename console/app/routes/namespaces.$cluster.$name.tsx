import { Alert, Button, Stack } from "@mantine/core";
import { IconFolderOpen, IconTrash } from "@tabler/icons-react";
import { ScopedLink } from "~/shell/scope";
import { useState } from "react";
import { Outlet, redirect, useFetcher } from "react-router";
import type { Route } from "./+types/namespaces.$cluster.$name";
import { pageTitle } from "~/lib/brand";
import { formText } from "~/lib/form";
import {
  ConfirmDeleteModal,
  DetailTabs,
  PageHeader,
  PageHeaderFact,
  ResourceFacts,
  StatusBadge,
} from "~/ui";
import { notifyActionError } from "~/lib/action-feedback";
import { actionFailure } from "~/lib/errors";
import { detailTabPath, namespacePath, namespacesListPath } from "~/lib/format";
import { deleteNamespace, getNamespace } from "~/namespaces/namespaces.server";
import { useFetcherResult } from "~/lib/use-fetcher-result";

export function meta({ params }: Route.MetaArgs) {
  return [{ title: pageTitle(params.name ?? "Namespace") }];
}

export async function loader({ params }: Route.LoaderArgs) {
  const { cluster, name } = params;
  if (!cluster || !name) {
    throw new Response("Missing path params", { status: 400 });
  }
  const ns = await getNamespace(cluster, name);
  return { ns };
}

export async function action({ request, params }: Route.ActionArgs) {
  const { cluster, name } = params;
  if (!cluster || !name) {
    return { ok: false, error: "Missing path params" };
  }
  const form = await request.formData();
  const intent = formText(form, "intent");
  if (intent !== "delete") {
    return { ok: false, error: `Unknown intent: ${intent}`, intent };
  }
  try {
    await deleteNamespace(cluster, name);
    return redirect(namespacesListPath({ cluster }));
  } catch (err) {
    return actionFailure("namespace.delete", err, {
      intent,
      cluster,
      name,
    });
  }
}

export default function NamespaceDetailLayout({ loaderData }: Route.ComponentProps) {
  const { ns } = loaderData;
  const fetcher = useFetcher<{ ok?: boolean; error?: string }>();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const busy = fetcher.state !== "idle";
  const hasVms = ns.vmCount > 0;
  const base = namespacePath(ns);

  useFetcherResult(fetcher, (data) => {
    if (data.error) {
      notifyActionError("Delete failed", data.error);
    }
  });

  return (
    <Stack gap="md">
      <PageHeader
        back={{ label: "Namespaces", to: namespacesListPath() }}
        title={ns.name}
        status={<StatusBadge status={ns.phase} title="Phase" />}
        facts={
          <ResourceFacts resource={ns} listPath={namespacesListPath}>
            <PageHeaderFact label="Kind">Namespace</PageHeaderFact>
          </ResourceFacts>
        }
        actions={
          <>
            <Button
              component={ScopedLink}
              to="/dashboard"
              variant="default"
              leftSection={<IconFolderOpen size={16} />}
            >
              Open project
            </Button>
            <Button
              color="red"
              variant="light"
              leftSection={<IconTrash size={16} />}
              disabled={busy || hasVms}
              onClick={() => setDeleteOpen(true)}
            >
              Delete
            </Button>
          </>
        }
      />

      {hasVms && (
        <Alert color="yellow" variant="light" title="VMs present">
          Delete is blocked while {ns.vmCount} VirtualMachine(s) still exist in this
          namespace. Stop and delete those VMs first.
        </Alert>
      )}

      <DetailTabs
        items={[
          { label: "Overview", to: detailTabPath(base, "overview"), end: true },
          { label: "YAML", to: detailTabPath(base, "yaml") },
        ]}
      />

      <Outlet />

      <ConfirmDeleteModal
        opened={deleteOpen}
        resourceName={ns.name}
        identity={`${ns.cluster}/${ns.name}`}
        title="Delete Namespace"
        confirmLabel="Delete Namespace"
        warning="Deletes the Kubernetes Namespace and cascades namespaced resources. Blocked while VirtualMachines still exist."
        loading={busy}
        onClose={() => setDeleteOpen(false)}
        onConfirm={() => {
          void fetcher.submit({ intent: "delete" }, { method: "post" });
          setDeleteOpen(false);
        }}
      />
    </Stack>
  );
}
