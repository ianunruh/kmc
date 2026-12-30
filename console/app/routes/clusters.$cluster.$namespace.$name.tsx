import { Alert, Stack } from "@mantine/core";
import { Outlet } from "react-router";
import type { Route } from "./+types/clusters.$cluster.$namespace.$name";
import { pageTitle } from "~/lib/brand";
import { DetailTabs, PageHeader, ResourceFacts, ResourceStatus } from "~/ui";
import { detailTabPath, kubeClusterPath, kubeClustersListPath } from "~/lib/format";
import { getKubeCluster } from "~/clusters/clusters.server";

export function meta({ params }: Route.MetaArgs) {
  return [{ title: pageTitle(params.name ?? "Cluster") }];
}

export async function loader({ params }: Route.LoaderArgs) {
  const { cluster, namespace, name } = params;
  if (!cluster || !namespace || !name) {
    throw new Response("Missing path params", { status: 400 });
  }
  const kubeCluster = await getKubeCluster(cluster, namespace, name);
  return { kubeCluster };
}

export default function ClusterDetailLayout({ loaderData }: Route.ComponentProps) {
  const { kubeCluster } = loaderData;
  const base = kubeClusterPath(kubeCluster);

  return (
    <Stack gap="md">
      <PageHeader
        back={{ label: "Kubernetes", to: kubeClustersListPath() }}
        title={kubeCluster.name}
        badges={<ResourceStatus resource={kubeCluster} listPath={kubeClustersListPath} />}
        facts={<ResourceFacts resource={kubeCluster} listPath={kubeClustersListPath} />}
      />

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
