import { Alert, Badge, Stack } from "@mantine/core";
import { Outlet } from "react-router";
import type { Route } from "./+types/transit-gateways.$cluster.$name";
import { pageTitle } from "~/lib/brand";
import {
  DetailTabs,
  PageHeader,
  PageHeaderFact,
  ResourceFacts,
  ResourceStatus,
} from "~/ui";
import { detailTabPath, transitGatewayPath, transitGatewaysListPath } from "~/lib/format";
import { getTransitGateway } from "~/transitgateways/transitgateways.server";

export function meta({ params }: Route.MetaArgs) {
  return [{ title: pageTitle(params.name ?? "Transit gateway") }];
}

export async function loader({ params }: Route.LoaderArgs) {
  const { cluster, name } = params;
  if (!cluster || !name) {
    throw new Response("Missing path params", { status: 400 });
  }
  const tgw = await getTransitGateway(cluster, name);
  return { tgw };
}

export default function TransitGatewayDetailLayout({ loaderData }: Route.ComponentProps) {
  const { tgw } = loaderData;
  const base = transitGatewayPath(tgw);

  return (
    <Stack gap="md">
      <PageHeader
        back={{ label: "Transit Gateways", to: transitGatewaysListPath() }}
        title={tgw.name}
        badges={
          <>
            <ResourceStatus resource={tgw} listPath={transitGatewaysListPath} />
            {tgw.bgp?.enabled ? (
              <Badge variant="light" color="cyan">
                BGP
              </Badge>
            ) : null}
          </>
        }
        facts={
          <ResourceFacts resource={tgw} listPath={transitGatewaysListPath}>
            <PageHeaderFact label="Kind">TransitGateway</PageHeaderFact>
          </ResourceFacts>
        }
      />

      {tgw.message && tgw.phase !== "Ready" && (
        <Alert
          color={tgw.phase === "Error" ? "red" : "yellow"}
          variant="light"
          title={tgw.phase === "Error" ? "Error" : "Status"}
        >
          {tgw.message}
        </Alert>
      )}

      <DetailTabs
        items={[
          { label: "Overview", to: detailTabPath(base, "overview"), end: true },
          { label: "BGP", to: detailTabPath(base, "bgp") },
          { label: "Events", to: detailTabPath(base, "events") },
          { label: "YAML", to: detailTabPath(base, "yaml") },
        ]}
      />

      <Outlet />
    </Stack>
  );
}
