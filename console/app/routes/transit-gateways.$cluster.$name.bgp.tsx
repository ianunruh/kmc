import { Alert, Code, SimpleGrid, Stack, Text } from "@mantine/core";
import { useRouteLoaderData } from "react-router";
import type { Route } from "./+types/transit-gateways.$cluster.$name.bgp";
import type { loader as detailLoader } from "./transit-gateways.$cluster.$name";
import { CopyableValue, DetailField, DetailSection } from "~/ui";
import { tracedLoader } from "~/lib/request-traces.server";
import {
  getTransitGateway,
  listTransitGatewayBGPSpeakers,
} from "~/transitgateways/transitgateways.server";
import { TransitBGPGraph } from "~/transitgateways/bgp-graph";

const LAYOUT_ID = "routes/transit-gateways.$cluster.$name";

export const loader = tracedLoader(async ({ params }: Route.LoaderArgs) => {
  const { cluster, name } = params;
  if (!cluster || !name) {
    throw new Response("Missing path params", { status: 400 });
  }
  const tgw = await getTransitGateway(cluster, name);
  const speakers = await listTransitGatewayBGPSpeakers(cluster, tgw);
  return { speakers };
});

export default function TransitGatewayBGPTab({ loaderData }: Route.ComponentProps) {
  const { tgw } = useRouteLoaderData(LAYOUT_ID) as Awaited<
    ReturnType<typeof detailLoader>
  >;
  const { speakers } = loaderData;
  const bgp = tgw.bgp;
  const speakerErrors = speakers.filter((s) => s.lastError);

  return (
    <Stack gap="md">
      <DetailSection title="BGP (eBGP mesh)">
        {bgp?.enabled ? (
          <Stack gap="sm">
            <Text size="sm" c="dimmed">
              Attachments whose routers have <Code>spec.bgp.asn</Code> form eBGP sessions
              on this transit CIDR. The gateway is the L2 fabric — FRR runs on the
              routers. Click a router or a session edge for advertised and received
              prefixes.
            </Text>
            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
              <DetailField label="Mesh" value="enabled" />
              <DetailField
                label="Export learned"
                value={bgp.exportLearned ? "on" : "off"}
              />
              <DetailField
                label="Transit CIDR"
                value={tgw.cidr ? <CopyableValue value={tgw.cidr} /> : "—"}
              />
              <DetailField
                label="BGP routers"
                value={
                  <Code>
                    {speakers.filter((s) => s.hasBGP).length}/{speakers.length}
                  </Code>
                }
              />
            </SimpleGrid>
            {speakerErrors.length > 0 ? (
              <Alert color="red" variant="light" title="BGP errors">
                <Stack gap={6}>
                  {speakerErrors.map((s) => (
                    <Text key={s.attachmentName} size="sm">
                      {s.name || s.attachmentName}: {s.lastError}
                    </Text>
                  ))}
                </Stack>
              </Alert>
            ) : null}
          </Stack>
        ) : (
          <Text size="sm" c="dimmed">
            BGP is off. Set <Code>spec.bgp.enabled</Code> on this TransitGateway and{" "}
            <Code>spec.bgp.asn</Code> on attached routers. Static attachment prefixes stay
            on the ip-route path and are never BGP-exported.
          </Text>
        )}
      </DetailSection>

      {bgp?.enabled ? (
        <DetailSection title="Sessions">
          {speakers.length === 0 ? (
            <Text size="sm" c="dimmed">
              No router attachments on this transit gateway.
            </Text>
          ) : (
            <TransitBGPGraph tgwName={tgw.name} cidr={tgw.cidr} speakers={speakers} />
          )}
        </DetailSection>
      ) : null}
    </Stack>
  );
}
