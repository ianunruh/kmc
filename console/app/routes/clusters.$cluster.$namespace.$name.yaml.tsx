import type { Route } from "./+types/clusters.$cluster.$namespace.$name.yaml";
import { YamlPanel } from "~/ui";
import { getKubeClusterYaml } from "~/clusters/clusters.server";

export async function loader({ params }: Route.LoaderArgs) {
  const { cluster, namespace, name } = params;
  if (!cluster || !namespace || !name) {
    throw new Response("Missing path params", { status: 400 });
  }
  const yaml = await getKubeClusterYaml(cluster, namespace, name);
  return { yaml };
}

export default function ClusterYamlTab({ loaderData }: Route.ComponentProps) {
  return <YamlPanel yaml={loaderData.yaml} />;
}
