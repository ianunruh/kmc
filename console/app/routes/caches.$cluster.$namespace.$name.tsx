import { Button, Stack } from "@mantine/core";
import { IconTrash } from "@tabler/icons-react";
import { useState } from "react";
import { Outlet, redirect, useFetcher } from "react-router";
import type { Route } from "./+types/caches.$cluster.$namespace.$name";
import { deleteCache, getCache } from "~/caches/caches.server";
import { cacheDisplayName, cachePath, cachesListPath } from "~/caches/options";
import { pageTitle } from "~/lib/brand";
import { actionFailure } from "~/lib/errors";
import { formText } from "~/lib/form";
import { notifyActionError } from "~/lib/action-feedback";
import { useFetcherResult } from "~/lib/use-fetcher-result";
import {
  ConfirmDeleteModal,
  DetailTabs,
  PageHeader,
  PageHeaderFact,
  ResourceFacts,
  ResourceStatus,
} from "~/ui";

export function meta({ params }: Route.MetaArgs) {
  return [{ title: pageTitle(cacheDisplayName(params)) }];
}
export async function loader({ params }: Route.LoaderArgs) {
  return getCache(params);
}
export async function action({ params, request }: Route.ActionArgs) {
  const form = await request.formData();
  if (formText(form, "intent") !== "delete") return { error: "Unknown cache action" };
  try {
    await deleteCache(params, formText(form, "uid"));
    return redirect(
      cachesListPath({ cluster: params.cluster, namespace: params.namespace }),
    );
  } catch (error) {
    return actionFailure("cache.delete", error, params);
  }
}

export default function CacheDetail({ loaderData: c }: Route.ComponentProps) {
  const [opened, setOpened] = useState(false);
  const fetcher = useFetcher<typeof action>();
  useFetcherResult(fetcher, (data) => {
    if (data.error) notifyActionError("Delete failed", data.error);
  });
  const base = cachePath(c);
  const busy = fetcher.state !== "idle";
  const canDelete = c.owner === "KMC" && !!c.uid && c.status !== "Deleting";
  return (
    <Stack gap="md">
      <PageHeader
        title={cacheDisplayName(c)}
        back={{ label: "Cache", to: cachesListPath({ cluster: c.cluster }) }}
        status={<ResourceStatus resource={c} listPath={cachesListPath} />}
        facts={
          <ResourceFacts
            resource={{ cluster: c.cluster, age: c.age }}
            listPath={cachesListPath}
          >
            <PageHeaderFact label="Service">{c.name}</PageHeaderFact>
            <PageHeaderFact label="Ownership">
              {c.owner}
              {c.app && ` · ${c.app}`}
            </PageHeaderFact>
            <PageHeaderFact label="Engine">Valkey {c.version}</PageHeaderFact>
          </ResourceFacts>
        }
        actions={
          canDelete ? (
            <Button
              color="red"
              variant="light"
              leftSection={<IconTrash size={16} />}
              disabled={busy}
              onClick={() => setOpened(true)}
            >
              Delete
            </Button>
          ) : undefined
        }
        description={
          c.owner !== "KMC"
            ? "Read-only in KMC. " +
              (c.app
                ? `Manage this cache through ${c.app}.`
                : "Manage this cache at its source.")
            : undefined
        }
      />
      <DetailTabs
        items={[
          { label: "Overview", to: base, end: true },
          { label: "Access", to: base + "/access" },
          { label: "Events", to: base + "/events" },
          { label: "YAML", to: base + "/yaml" },
        ]}
      />
      <Outlet />
      {canDelete && (
        <ConfirmDeleteModal
          opened={opened}
          resourceName={c.name}
          identity={`${c.cluster}/${c.namespace}/${c.name}`}
          title="Delete cache"
          confirmLabel="Delete cache"
          warning={
            c.deleteVolume
              ? "This deletes the cache and its persistent volume. All data will be lost."
              : "This deletes the cache and disconnects all clients. In-memory data will be lost."
          }
          loading={busy}
          onClose={() => setOpened(false)}
          onConfirm={() => {
            setOpened(false);
            void fetcher.submit({ intent: "delete", uid: c.uid! }, { method: "post" });
          }}
        />
      )}
    </Stack>
  );
}
