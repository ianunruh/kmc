import { Alert, Anchor, Badge, Group, Stack, Title } from "@mantine/core";
import { IconArrowLeft } from "@tabler/icons-react";
import { Link, Outlet } from "react-router";
import type { Route } from "./+types/transit-gateways.$cluster.$name";
import { pageTitle } from "~/lib/brand";
import { StatusBadge } from "~/ui/status-badge";
import { DetailTabs, ResourceIdentity, ResourceLink } from "~/ui";
import { detailTabPath, transitGatewayPath, transitGatewaysListPath } from "~/lib/format";
import { getTransitGateway } from "~/transitgateways/transitgateways.server";
import { tracedLoader } from "~/lib/request-traces.server";

export function meta({ params }: Route.MetaArgs) {
  return [{ title: pageTitle(params.name ?? "Transit gateway") }];
}

export const loader = tracedLoader(async ({ params }: Route.LoaderArgs) => {
  const { cluster, name } = params;
  if (!cluster || !name) {
    throw new Response("Missing path params", { status: 400 });
  }
  const tgw = await getTransitGateway(cluster, name);
  return { tgw };
});

export default function TransitGatewayDetailLayout({ loaderData }: Route.ComponentProps) {
  const { tgw } = loaderData;
  const base = transitGatewayPath(tgw);

  return (
    <Stack gap="md">
      <Group justify="space-between" align="flex-start">
        <div>
          <Anchor component={Link} to="/transit-gateways" size="sm" c="dimmed">
            <Group gap={4}>
              <IconArrowLeft size={14} />
              Transit Gateways
            </Group>
          </Anchor>
          <Group gap="sm" mt={6} align="center">
            <Title order={2} size="h3">
              {tgw.name}
            </Title>
            <ResourceLink
              to={transitGatewaysListPath({
                cluster: tgw.cluster,
                phase: tgw.phase,
              })}
              underline="never"
            >
              <StatusBadge status={tgw.phase} />
            </ResourceLink>
            {tgw.bgp?.enabled ? (
              <Badge variant="light" color="cyan">
                BGP
              </Badge>
            ) : null}
          </Group>
          <ResourceIdentity
            items={[
              {
                label: tgw.cluster,
                to: transitGatewaysListPath({ cluster: tgw.cluster }),
              },
              { label: "TransitGateway" },
            ]}
          />
        </div>
      </Group>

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
