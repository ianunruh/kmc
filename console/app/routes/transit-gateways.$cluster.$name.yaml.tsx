import type { Route } from "./+types/transit-gateways.$cluster.$name.yaml";
import { YamlPanel } from "~/ui";
import { getTransitGatewayYaml } from "~/transitgateways/transitgateways.server";
import { tracedLoader } from "~/lib/request-traces.server";

export const loader = tracedLoader(async ({ params }: Route.LoaderArgs) => {
  const { cluster, name } = params;
  if (!cluster || !name) {
    throw new Response("Missing path params", { status: 400 });
  }
  const yaml = await getTransitGatewayYaml(cluster, name);
  return { yaml };
});

export default function TransitGatewayYamlTab({ loaderData }: Route.ComponentProps) {
  return <YamlPanel yaml={loaderData.yaml} />;
}
