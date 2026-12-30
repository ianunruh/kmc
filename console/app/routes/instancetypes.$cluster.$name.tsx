import { Alert, Badge, Button, Stack } from "@mantine/core";
import { IconPencil, IconTrash } from "@tabler/icons-react";
import { useState } from "react";
import { Link, Outlet, redirect, useFetcher } from "react-router";
import type { Route } from "./+types/instancetypes.$cluster.$name";
import { pageTitle } from "~/lib/brand";
import { formText } from "~/lib/form";
import {
  ConfirmDeleteModal,
  DetailTabs,
  PageHeader,
  PageHeaderFact,
  ResourceFacts,
} from "~/ui";
import { notifyActionError } from "~/lib/action-feedback";
import { actionFailure } from "~/lib/errors";
import {
  detailTabPath,
  instanceTypeEditPath,
  instanceTypePath,
  instanceTypesListPath,
} from "~/lib/format";
import {
  deleteClusterInstanceType,
  getClusterInstanceType,
} from "~/instancetypes/instancetypes.server";
import { instanceTypeClassLabel } from "~/instancetypes/options";
import { useFetcherResult } from "~/lib/use-fetcher-result";

export function meta({ params }: Route.MetaArgs) {
  return [{ title: pageTitle(params.name ?? "Instance type") }];
}

export async function loader({ params }: Route.LoaderArgs) {
  const { cluster, name } = params;
  if (!cluster || !name) {
    throw new Response("Missing path params", { status: 400 });
  }
  const it = await getClusterInstanceType(cluster, name);
  return { it };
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
    await deleteClusterInstanceType(cluster, name);
    return redirect("/instancetypes");
  } catch (err) {
    return actionFailure("instancetype.delete", err, {
      intent,
      cluster,
      name,
    });
  }
}

export default function InstanceTypeDetailLayout({ loaderData }: Route.ComponentProps) {
  const { it } = loaderData;
  const fetcher = useFetcher<{ ok?: boolean; error?: string }>();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const busy = fetcher.state !== "idle";
  const base = instanceTypePath(it);

  useFetcherResult(fetcher, (data) => {
    if (data.error) {
      notifyActionError("Delete failed", data.error);
    }
  });

  return (
    <Stack gap="md">
      <PageHeader
        back={{ label: "Instance Types", to: instanceTypesListPath() }}
        title={it.name}
        badges={
          it.builtin ? (
            <Badge variant="light" color="blue">
              Built-in
            </Badge>
          ) : (
            <Badge variant="light" color="gray">
              Custom
            </Badge>
          )
        }
        facts={
          <ResourceFacts resource={it} listPath={instanceTypesListPath}>
            <PageHeaderFact label="Kind">
              VirtualMachineClusterInstancetype
            </PageHeaderFact>
            {it.class && (
              <PageHeaderFact label="Class">
                <span title={it.class}>{instanceTypeClassLabel(it.class)}</span>
              </PageHeaderFact>
            )}
          </ResourceFacts>
        }
        actions={
          !it.builtin && (
            <>
              <Button
                component={Link}
                to={instanceTypeEditPath(it)}
                variant="default"
                leftSection={<IconPencil size={16} />}
              >
                Edit
              </Button>
              <Button
                color="red"
                variant="light"
                leftSection={<IconTrash size={16} />}
                disabled={busy}
                onClick={() => setDeleteOpen(true)}
              >
                Delete
              </Button>
            </>
          )
        }
      />

      {it.builtin && (
        <Alert color="blue" variant="light" title="Built-in instance type">
          Provided by the KubeVirt operator / common-instancetypes
          {it.vendor ? ` (${it.vendor})` : ""}. These types are managed outside kmc and
          cannot be edited or deleted here.
        </Alert>
      )}

      <DetailTabs
        items={[
          { label: "Overview", to: detailTabPath(base, "overview"), end: true },
          { label: "YAML", to: detailTabPath(base, "yaml") },
        ]}
      />

      <Outlet />

      {!it.builtin && (
        <ConfirmDeleteModal
          opened={deleteOpen}
          resourceName={it.name}
          identity={`${it.cluster}/${it.name}`}
          title="Delete instance type"
          confirmLabel="Delete Instance Type"
          loading={busy}
          onClose={() => setDeleteOpen(false)}
          onConfirm={() => {
            setDeleteOpen(false);
            void fetcher.submit({ intent: "delete" }, { method: "post" });
          }}
        />
      )}
    </Stack>
  );
}
