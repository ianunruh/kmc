import { ScopedLink as Link, usePlacement } from "~/shell/scope";
import { Alert, Button, Select, SimpleGrid, Stack, Text, TextInput } from "@mantine/core";
import { useState } from "react";
import { Form, redirect, useNavigation } from "react-router";
import type { Route } from "./+types/caches.create";
import { createCache, listCacheTargets } from "~/caches/caches.server";
import { CACHE_SIZES, cachePath } from "~/caches/options";
import { pageTitle } from "~/lib/brand";
import { actionFailure } from "~/lib/errors";
import { formText } from "~/lib/form";
import { FormActions, FormSection, PageHeader } from "~/ui";

export function meta() {
  return [{ title: pageTitle("Create cache") }];
}
export async function loader() {
  return listCacheTargets();
}
export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();
  try {
    const id = await createCache({
      cluster: formText(form, "cluster"),
      namespace: formText(form, "namespace"),
      name: formText(form, "name").trim(),
      size: formText(form, "size"),
      persistence: formText(form, "persistence"),
    });
    return redirect(cachePath(id));
  } catch (error) {
    return actionFailure("cache.create", error);
  }
}

export default function CreateCache({
  loaderData: { targets, errors },
  actionData,
}: Route.ComponentProps) {
  const placement = usePlacement(
    targets.map((t) => ({ id: t.cluster })),
    targets[0]?.cluster,
  );
  const [cluster, setCluster] = useState(placement.cluster);
  const [namespace, setNamespace] = useState(
    targets.find(
      (t) =>
        t.cluster === cluster &&
        (!placement.namespace || t.namespace === placement.namespace),
    )?.namespace ?? "",
  );
  const target = targets.find((t) => t.cluster === cluster && t.namespace === namespace);
  const [customName, setCustomName] = useState<string>();
  const name = customName ?? (target?.defaultTaken ? "" : "valkey");
  const nameTaken = target?.defaultTaken && name.trim() === "valkey";
  const [size, setSize] = useState("small");
  const [mode, setMode] = useState("none");
  const busy = useNavigation().state !== "idle";
  const preset = CACHE_SIZES[size as keyof typeof CACHE_SIZES];
  return (
    <Form method="post">
      <Stack gap="md">
        <PageHeader
          back={{ label: "Cache", to: "/caches" }}
          title="Create cache"
          description="Standalone Valkey with a generated password, same-namespace access and Prometheus monitoring."
        />
        {errors.map((error) => (
          <Alert key={error} color="orange">
            {error}
          </Alert>
        ))}
        {actionData?.error && (
          <Alert color="red" title="Could not create cache">
            {actionData.error}
          </Alert>
        )}
        {!targets.length ? (
          <Alert title="No namespaces enabled">
            Enable cache creation by labeling an active namespace watched by the Valkey
            operator with <code>kmc.ianunruh.com/cache-allowed=true</code>.
          </Alert>
        ) : (
          <>
            <FormSection title="Placement">
              <SimpleGrid cols={{ base: 1, sm: 2 }}>
                <Select
                  label="Cluster"
                  name="cluster"
                  required
                  allowDeselect={false}
                  data={[...new Set(targets.map((t) => t.cluster))]}
                  value={cluster}
                  onChange={(v) => {
                    if (v) {
                      setCluster(v);
                      setNamespace(targets.find((t) => t.cluster === v)?.namespace ?? "");
                    }
                  }}
                />
                <Select
                  label="Namespace"
                  name="namespace"
                  required
                  allowDeselect={false}
                  data={targets
                    .filter((t) => t.cluster === cluster)
                    .map((t) => t.namespace)}
                  value={namespace}
                  onChange={(v) => {
                    if (v) setNamespace(v);
                  }}
                />
              </SimpleGrid>
              <TextInput
                name="name"
                label="Name"
                value={name}
                onChange={(event) => setCustomName(event.currentTarget.value)}
                placeholder={target?.defaultTaken ? "session-cache" : "valkey"}
                error={
                  nameTaken
                    ? "A service called valkey already exists in this namespace."
                    : undefined
                }
                required
                maxLength={54}
                description={
                  target?.defaultTaken
                    ? "This namespace already has a valkey service. Choose another name for a second cache."
                    : "Use lowercase letters, numbers and hyphens. Start with a letter. This will also be the service name."
                }
              />
            </FormSection>
            <FormSection title="Capacity and persistence">
              <SimpleGrid cols={{ base: 1, sm: 2 }}>
                <Select
                  label="Size"
                  name="size"
                  value={size}
                  onChange={(v) => {
                    if (v) setSize(v);
                  }}
                  allowDeselect={false}
                  data={Object.entries(CACHE_SIZES).map(([value, p]) => ({
                    value,
                    label: `${p.label} · ${p.memory} MiB cache`,
                  }))}
                />
                <Select
                  label="Persistence"
                  name="persistence"
                  value={mode}
                  onChange={(v) => {
                    if (v) setMode(v);
                  }}
                  allowDeselect={false}
                  data={[
                    { value: "none", label: "Ephemeral" },
                    {
                      value: "aof",
                      label: `Append-only file · ${preset.storage} volume`,
                    },
                  ]}
                />
              </SimpleGrid>
              <Text size="sm" c="dimmed">
                The container requests {preset.cpu} CPU and {preset.memory} MiB of memory.
                Its memory limit is {preset.memory * 2} MiB.
              </Text>
              <Text size="sm">
                {mode === "none"
                  ? "Valkey evicts the least recently used keys at capacity. Restarting the server clears the cache."
                  : "Valkey rejects writes that need more memory at capacity. The volume uses the default storage class and is deleted with the cache."}
              </Text>
            </FormSection>
            <FormActions>
              <Button component={Link} variant="default" to="/caches">
                Cancel
              </Button>
              <Button
                type="submit"
                loading={busy}
                disabled={!target || !name.trim() || nameTaken}
              >
                Create cache
              </Button>
            </FormActions>
          </>
        )}
      </Stack>
    </Form>
  );
}
