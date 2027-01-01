import { Alert, Button, Stack } from "@mantine/core";
import { IconTrash } from "@tabler/icons-react";
import { useState } from "react";
import { Outlet, redirect, useFetcher } from "react-router";
import type { Route } from "./+types/datavolumes.$cluster.$namespace.$name";
import { pageTitle } from "~/lib/brand";
import { formText } from "~/lib/form";
import {
  ConfirmDeleteModal,
  DetailTabs,
  PageHeader,
  PageHeaderFact,
  ResourceFacts,
  ResourceStatus,
  ResourceLink,
} from "~/ui";
import { notifyActionError, notifyActionSuccess } from "~/lib/action-feedback";
import { actionFailure } from "~/lib/errors";
import { dataVolumePath, dataVolumesListPath, detailTabPath, vmPath } from "~/lib/format";
import { deleteDataVolume, getDataVolume } from "~/datavolumes/datavolumes.server";
import { useFetcherResult } from "~/lib/use-fetcher-result";

export function meta({ params }: Route.MetaArgs) {
  return [{ title: pageTitle(params.name ?? "DataVolume") }];
}

export async function loader({ params }: Route.LoaderArgs) {
  const { cluster, namespace, name } = params;
  if (!cluster || !namespace || !name) {
    throw new Response("Missing path params", { status: 400 });
  }
  const dv = await getDataVolume(cluster, namespace, name);
  return { dv };
}

export async function action({ request, params }: Route.ActionArgs) {
  const { cluster, namespace, name } = params;
  if (!cluster || !namespace || !name) {
    return { ok: false, error: "Missing path params" };
  }
  const form = await request.formData();
  const intent = formText(form, "intent");
  if (intent !== "delete") {
    return { ok: false, error: `Unknown intent: ${intent}`, intent };
  }
  try {
    await deleteDataVolume(cluster, namespace, name);
    return redirect(dataVolumesListPath({ cluster, namespace }));
  } catch (err) {
    return actionFailure("datavolume.delete", err, {
      intent,
      cluster,
      namespace,
      name,
    });
  }
}

export default function DataVolumeDetailLayout({ loaderData }: Route.ComponentProps) {
  const { dv } = loaderData;
  const fetcher = useFetcher<{ ok?: boolean; error?: string }>();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const busy = fetcher.state !== "idle";
  const base = dataVolumePath(dv);

  useFetcherResult(fetcher, (data) => {
    if (data.error) {
      notifyActionError("Delete failed", data.error);
    } else if (data.ok) {
      notifyActionSuccess("Done", "DataVolume deleted");
    }
  });

  return (
    <Stack gap="md">
      <PageHeader
        back={{ label: "Data Volumes", to: dataVolumesListPath() }}
        title={dv.name}
        status={<ResourceStatus resource={dv} listPath={dataVolumesListPath} />}
        facts={
          <ResourceFacts resource={dv} listPath={dataVolumesListPath}>
            <PageHeaderFact label="Owner">
              {dv.ownerKind === "VirtualMachine" && dv.ownerName ? (
                <ResourceLink
                  to={vmPath({
                    cluster: dv.cluster,
                    namespace: dv.namespace,
                    name: dv.ownerName,
                  })}
                >
                  {dv.ownerKind}/{dv.ownerName}
                </ResourceLink>
              ) : dv.ownerName ? (
                [dv.ownerKind, dv.ownerName].filter(Boolean).join("/")
              ) : null}
            </PageHeaderFact>
          </ResourceFacts>
        }
        actions={
          <Button
            color="red"
            variant="light"
            leftSection={<IconTrash size={16} />}
            disabled={busy}
            onClick={() => setDeleteOpen(true)}
          >
            Delete
          </Button>
        }
      />

      {dv.message && (
        <Alert color="yellow" variant="light" title="Status message">
          {dv.message}
        </Alert>
      )}

      <DetailTabs
        items={[
          { label: "Overview", to: detailTabPath(base, "overview"), end: true },
          { label: "Events", to: detailTabPath(base, "events") },
          { label: "YAML", to: detailTabPath(base, "yaml") },
        ]}
      />

      <Outlet />

      <ConfirmDeleteModal
        opened={deleteOpen}
        resourceName={dv.name}
        identity={`${dv.cluster}/${dv.namespace}/${dv.name}`}
        title="Delete data volume"
        confirmLabel="Delete DataVolume"
        warning="The backing PVC may also be removed."
        loading={busy}
        onClose={() => setDeleteOpen(false)}
        onConfirm={() => {
          setDeleteOpen(false);
          void fetcher.submit({ intent: "delete" }, { method: "post" });
        }}
      />
    </Stack>
  );
}
