import { Code, SimpleGrid, Stack, Text } from "@mantine/core";
import { useRouteLoaderData } from "react-router";
import type { loader as detailLoader } from "./transit-gateways.$cluster.$name";
import {
  ClampedText,
  ConditionsSection,
  DetailField,
  DetailSection,
  ResourceLink,
  ResourceTable,
  StatusBadge,
  Table,
} from "~/ui";
import {
  formatAge,
  formatDateTime,
  routerPath,
  transitGatewaysListPath,
} from "~/lib/format";

const LAYOUT_ID = "routes/transit-gateways.$cluster.$name";

export default function TransitGatewayOverviewTab() {
  const { tgw } = useRouteLoaderData(LAYOUT_ID) as Awaited<
    ReturnType<typeof detailLoader>
  >;
  const labels = Object.entries(tgw.labels);
  const vlanPinned = tgw.specVlan != null && tgw.specVlan > 0;

  return (
    <Stack gap="md">
      <DetailSection title="Overview">
        <SimpleGrid cols={{ base: 1, sm: 2, md: 3 }} spacing="sm">
          <DetailField
            label="Phase"
            value={
              <ResourceLink
                to={transitGatewaysListPath({
                  cluster: tgw.cluster,
                  phase: tgw.phase,
                })}
                underline="never"
              >
                <StatusBadge status={tgw.phase} />
              </ResourceLink>
            }
          />
          <DetailField label="CIDR" value={tgw.cidr ? <Code>{tgw.cidr}</Code> : "—"} />
          <DetailField
            label="VLAN"
            value={
              tgw.vlan != null ? (
                <Stack gap={2}>
                  <Code>{tgw.vlan}</Code>
                  {vlanPinned && (
                    <Text size="xs" c="dimmed">
                      pinned in spec
                    </Text>
                  )}
                </Stack>
              ) : (
                "—"
              )
            }
          />
          <DetailField label="VLAN pool" value={tgw.vlanPool ?? "—"} />
          <DetailField
            label="Bridge"
            value={tgw.bridge ? <Code>{tgw.bridge}</Code> : "—"}
          />
          <DetailField
            label="Network"
            value={tgw.network ? <Code>{tgw.network}</Code> : "—"}
          />
          <DetailField
            label="QoS delay"
            value={
              tgw.qosDelay || (tgw.qosPaths && tgw.qosPaths.length > 0) ? (
                <Stack gap={2}>
                  {tgw.qosDelay ? (
                    <Code>{tgw.qosDelay}</Code>
                  ) : (
                    <Text size="sm" c="dimmed">
                      paths only
                    </Text>
                  )}
                  {tgw.qosJitter ? (
                    <Text size="xs" c="dimmed">
                      jitter {tgw.qosJitter}
                    </Text>
                  ) : (
                    <Text size="xs" c="dimmed">
                      one-way egress; RTT ≈ 2× path delay
                    </Text>
                  )}
                </Stack>
              ) : (
                "—"
              )
            }
          />
          <DetailField
            label="Attachments"
            value={
              <Text size="sm" ff="monospace">
                {tgw.readyCount} / {tgw.attachmentCount} ready
              </Text>
            }
          />
          <DetailField label="Age" value={formatAge(tgw.age)} />
          <DetailField label="Created" value={formatDateTime(tgw.age)} />
          <DetailField
            label="Cluster"
            value={
              <ResourceLink to={transitGatewaysListPath({ cluster: tgw.cluster })} dimmed>
                {tgw.cluster}
              </ResourceLink>
            }
          />
        </SimpleGrid>
      </DetailSection>

      <DetailSection title={`Attachments (${tgw.attachments.length})`}>
        {tgw.attachments.length === 0 ? (
          <Text size="sm" c="dimmed">
            No router attachments on this transit gateway.
          </Text>
        ) : (
          <ResourceTable
            isEmpty={false}
            headers={["Name", "Router", "Address", "Prefixes", "Ready", "Message"]}
          >
            {tgw.attachments.map((att) => {
              const routerKey = `${att.routerNamespace}/${att.routerName}`;
              const address =
                att.address && att.prefixLength
                  ? `${att.address}/${att.prefixLength}`
                  : att.address;
              return (
                <Table.Tr key={att.name || routerKey}>
                  <Table.Td>
                    <Text size="sm" ff="monospace">
                      {att.name || "—"}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    {att.routerName ? (
                      <Stack gap={2}>
                        <ResourceLink
                          to={routerPath({
                            cluster: tgw.cluster,
                            namespace: att.routerNamespace || "default",
                            name: att.routerName,
                          })}
                        >
                          {att.routerName}
                        </ResourceLink>
                        {att.routerNamespace ? (
                          <Text size="xs" c="dimmed">
                            {att.routerNamespace}
                          </Text>
                        ) : null}
                      </Stack>
                    ) : (
                      <Text size="sm" c="dimmed">
                        —
                      </Text>
                    )}
                  </Table.Td>
                  <Table.Td>
                    {address ? (
                      <Code>{address}</Code>
                    ) : (
                      <Text size="sm" c="dimmed">
                        —
                      </Text>
                    )}
                  </Table.Td>
                  <Table.Td>
                    {att.prefixes.length > 0 ? (
                      <Stack gap={2}>
                        {att.prefixes.map((p) => (
                          <Code key={p}>{p}</Code>
                        ))}
                      </Stack>
                    ) : (
                      <Text size="sm" c="dimmed">
                        —
                      </Text>
                    )}
                  </Table.Td>
                  <Table.Td>
                    <StatusBadge status={att.ready ? "Ready" : "Pending"} />
                  </Table.Td>
                  <Table.Td>
                    <ClampedText size="sm" c="dimmed" maw={320} lineClamp={2}>
                      {att.message ?? "—"}
                    </ClampedText>
                  </Table.Td>
                </Table.Tr>
              );
            })}
          </ResourceTable>
        )}
      </DetailSection>

      {(tgw.qosPaths?.length ?? 0) > 0 && (
        <DetailSection title={`QoS paths (${tgw.qosPaths!.length})`}>
          <Text size="xs" c="dimmed" mb="sm">
            One-way delay on each attachment toward the peer. Round-trip is about twice
            the path delay.
          </Text>
          <ResourceTable
            isEmpty={false}
            headers={["Pair", "Delay", "Jitter"]}
          >
            {tgw.qosPaths!.map((p) => (
              <Table.Tr key={p.attachments.join("-")}>
                <Table.Td>
                  <Text size="sm" ff="monospace">
                    {p.attachments[0]} ↔ {p.attachments[1]}
                  </Text>
                </Table.Td>
                <Table.Td>
                  <Code>{p.delay}</Code>
                </Table.Td>
                <Table.Td>
                  {p.jitter ? (
                    <Code>{p.jitter}</Code>
                  ) : (
                    <Text size="sm" c="dimmed">
                      —
                    </Text>
                  )}
                </Table.Td>
              </Table.Tr>
            ))}
          </ResourceTable>
        </DetailSection>
      )}

      {labels.length > 0 && (
        <DetailSection title="Labels">
          <Stack gap={6}>
            {labels.map(([k, v]) => (
              <Text key={k} size="sm">
                <Code>{k}</Code>{" "}
                <Text span c="dimmed">
                  {v}
                </Text>
              </Text>
            ))}
          </Stack>
        </DetailSection>
      )}

      <ConditionsSection conditions={tgw.conditions} />
    </Stack>
  );
}
