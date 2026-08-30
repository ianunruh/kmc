import { Alert, Anchor, Code, Group, SimpleGrid, Stack, Text } from "@mantine/core";
import { Link, useRouteLoaderData } from "react-router";
import type { loader as detailLoader } from "./routers.$cluster.$namespace.$name";
import { CopyableValue, DetailField, DetailSection, StatusBadge } from "~/ui";
import { detailTabPath, routerPath } from "~/lib/format";

const LAYOUT_ID = "routes/routers.$cluster.$namespace.$name";

export default function RouterBGPTab() {
  const { router } = useRouteLoaderData(LAYOUT_ID) as Awaited<
    ReturnType<typeof detailLoader>
  >;
  const bgp = router.bgp;

  return (
    <Stack gap="md">
      <DetailSection title="BGP (ToR / PE)">
        {bgp?.enabled ? (
          <Stack gap="sm">
            <Text size="sm" c="dimmed">
              Sessions are compiled from this router&apos;s ASN + import
              allow-list, RouterAttachment listen-ranges, and TransitGateway
              eBGP. FRR config is not on the CR. Enable or change knobs in{" "}
              <Anchor component={Link} to={detailTabPath(routerPath(router), "yaml")} size="sm">
                YAML
              </Anchor>
              .
            </Text>
            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
              <DetailField
                label="Local AS"
                value={bgp.asn != null ? <Code>{String(bgp.asn)}</Code> : "—"}
              />
              <DetailField
                label="Router ID"
                value={
                  bgp.routerId ? <CopyableValue value={bgp.routerId} /> : "—"
                }
              />
              <DetailField
                label="Sessions"
                value={bgp.summary ? <Code>{bgp.summary}</Code> : "waiting for agent"}
              />
              <DetailField label="BFD" value={bgp.bfd ? "enabled" : "off"} />
            </SimpleGrid>
            <DetailField
              label="Import prefixes"
              value={
                (bgp.importPrefixes ?? []).length > 0 ? (
                  <Group gap={6} wrap="wrap">
                    {(bgp.importPrefixes ?? []).map((cidr) => (
                      <Code key={cidr}>{cidr}</Code>
                    ))}
                    {bgp.maxPrefix ? (
                      <Text size="sm" c="dimmed">
                        max {bgp.maxPrefix} per neighbor
                      </Text>
                    ) : null}
                  </Group>
                ) : (
                  "—"
                )
              }
            />
            {bgp.lastError ? (
              <Alert color="red" variant="light" title="BGP error">
                <Code block>{bgp.lastError}</Code>
              </Alert>
            ) : null}
          </Stack>
        ) : (
          <Text size="sm" c="dimmed">
            BGP is off. Set <Code>spec.bgp</Code> (ASN + import prefixes) on
            this Router and <Code>spec.bgp</Code> on attachments / the transit
            gateway. Static TGW prefixes and Tailscale extraRoutes stay
            independent — BGP locality is fabric-internal; Tailscale is an
            ingress pin.
          </Text>
        )}
      </DetailSection>

      {bgp?.enabled ? (
        <DetailSection title="Neighbors">
          {(bgp.neighbors ?? []).length === 0 ? (
            <Text size="sm" c="dimmed">
              No compiled sessions yet. Enable <Code>RouterAttachment.spec.bgp</Code>{" "}
              for a VPC listen-range, and/or <Code>TransitGateway.spec.bgp.enabled</Code>{" "}
              for eBGP to other region routers.
            </Text>
          ) : (
            <Stack gap={6}>
              {(bgp.neighbors ?? []).map((n) => (
                <Group key={n.name} gap="sm" justify="space-between">
                  <Group gap="sm">
                    <Code>{n.name}</Code>
                    {n.peerAddress ? (
                      <Text size="sm" c="dimmed">
                        {n.peerAddress}
                      </Text>
                    ) : null}
                  </Group>
                  <Group gap="sm">
                    <Text size="sm" c="dimmed">
                      {n.prefixesReceived ?? 0} pfx
                    </Text>
                    <StatusBadge status={n.state || "Idle"} />
                  </Group>
                </Group>
              ))}
            </Stack>
          )}
        </DetailSection>
      ) : null}

      {bgp?.enabled && (bgp.prefixes ?? []).length > 0 ? (
        <DetailSection title="Learned prefixes">
          <Stack gap={6}>
            {(bgp.prefixes ?? []).map((p) => (
              <Group key={p.cidr} gap="sm" justify="space-between">
                <Code>{p.cidr}</Code>
                <Text size="sm" c="dimmed">
                  {(p.nextHops ?? []).join(", ") || "—"}
                  {p.path ? `  AS ${p.path}` : ""}
                </Text>
              </Group>
            ))}
          </Stack>
        </DetailSection>
      ) : null}
    </Stack>
  );
}
