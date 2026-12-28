import { Alert, Anchor, Group, Stack, Title } from "@mantine/core";
import { IconArrowLeft } from "@tabler/icons-react";
import { Link, Outlet } from "react-router";
import type { Route } from "./+types/clusters.$cluster.$namespace.$name";
import { pageTitle } from "~/lib/brand";
import { StatusBadge } from "~/ui/status-badge";
import { DetailTabs, ResourceIdentity, ResourceLink } from "~/ui";
import { detailTabPath, kubeClusterPath, kubeClustersListPath } from "~/lib/format";
import { getKubeCluster } from "~/clusters/clusters.server";
import { tracedLoader } from "~/lib/request-traces.server";

export function meta({ params }: Route.MetaArgs) {
  return [{ title: pageTitle(params.name ?? "Cluster") }];
}

export const loader = tracedLoader(async ({ params }: Route.LoaderArgs) => {
  const { cluster, namespace, name } = params;
  if (!cluster || !namespace || !name) {
    throw new Response("Missing path params", { status: 400 });
  }
  const kubeCluster = await getKubeCluster(cluster, namespace, name);
  return { kubeCluster };
});

export default function ClusterDetailLayout({ loaderData }: Route.ComponentProps) {
  const { kubeCluster } = loaderData;
  const base = kubeClusterPath(kubeCluster);

  return (
    <Stack gap="md">
      <Group justify="space-between" align="flex-start">
        <div>
          <Anchor component={Link} to="/clusters" size="sm" c="dimmed">
            <Group gap={4}>
              <IconArrowLeft size={14} />
              Clusters
            </Group>
          </Anchor>
          <Group gap="sm" mt={6} align="center">
            <Title order={2} size="h3">
              {kubeCluster.name}
            </Title>
            <ResourceLink
              to={kubeClustersListPath({
                cluster: kubeCluster.cluster,
                status: kubeCluster.status,
              })}
              underline="never"
            >
              <StatusBadge status={kubeCluster.status} />
            </ResourceLink>
          </Group>
          <ResourceIdentity
            items={[
              {
                label: kubeCluster.cluster,
                to: kubeClustersListPath({ cluster: kubeCluster.cluster }),
              },
              {
                label: kubeCluster.namespace,
                to: kubeClustersListPath({
                  cluster: kubeCluster.cluster,
                  namespace: kubeCluster.namespace,
                }),
              },
            ]}
          />
        </div>
      </Group>

      {kubeCluster.failureMessage && (
        <Alert color="red" variant="light" title="Failure">
          {kubeCluster.failureMessage}
        </Alert>
      )}

      <DetailTabs
        items={[
          { label: "Overview", to: detailTabPath(base, "overview"), end: true },
          { label: "Machines", to: detailTabPath(base, "machines") },
          { label: "Nodes", to: detailTabPath(base, "nodes") },
          { label: "Workloads", to: detailTabPath(base, "workloads") },
          { label: "Events", to: detailTabPath(base, "events") },
          { label: "YAML", to: detailTabPath(base, "yaml") },
        ]}
      />

      <Outlet />
    </Stack>
  );
}
