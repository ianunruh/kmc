import { Code, SimpleGrid, Stack, Text } from "@mantine/core";
import { useRouteLoaderData } from "react-router";
import type { loader as detailLoader } from "./clusters.$cluster.$namespace.$name";
import {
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
  formatReplicaCounts,
  kubeClustersListPath,
  vpcPath,
} from "~/lib/format";

const LAYOUT_ID = "routes/clusters.$cluster.$namespace.$name";

export default function ClusterOverviewTab() {
  const { kubeCluster } = useRouteLoaderData(LAYOUT_ID) as Awaited<
    ReturnType<typeof detailLoader>
  >;
  const labels = Object.entries(kubeCluster.labels);
  const cp = kubeCluster.controlPlaneRef;
  const infra = kubeCluster.infrastructure;
  const network = kubeCluster.network;

  return (
    <Stack gap="md">
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md">
        <DetailSection title="Overview">
          <SimpleGrid cols={2} spacing="sm">
            <DetailField
              label="Status"
              value={
                <ResourceLink
                  to={kubeClustersListPath({
                    cluster: kubeCluster.cluster,
                    status: kubeCluster.status,
                  })}
                  underline="never"
                >
                  <StatusBadge status={kubeCluster.status} />
                </ResourceLink>
              }
            />
            <DetailField
              label="Phase"
              value={<StatusBadge status={kubeCluster.phase} />}
            />
            <DetailField
              label="Version"
              value={kubeCluster.version ? <Code>{kubeCluster.version}</Code> : "—"}
            />
            <DetailField
              label="Cluster class"
              value={
                kubeCluster.clusterClass ? <Code>{kubeCluster.clusterClass}</Code> : "—"
              }
            />
            <DetailField label="Age" value={formatAge(kubeCluster.age)} />
            <DetailField label="Created" value={formatDateTime(kubeCluster.age)} />
            <DetailField
              label="Cluster"
              value={
                <ResourceLink
                  to={kubeClustersListPath({ cluster: kubeCluster.cluster })}
                  dimmed
                >
                  {kubeCluster.cluster}
                </ResourceLink>
              }
            />
            <DetailField
              label="Namespace"
              value={
                <ResourceLink
                  to={kubeClustersListPath({
                    cluster: kubeCluster.cluster,
                    namespace: kubeCluster.namespace,
                  })}
                  dimmed
                >
                  {kubeCluster.namespace}
                </ResourceLink>
              }
            />
            <DetailField label="Paused" value={kubeCluster.paused ? "Yes" : "No"} />
            <DetailField
              label="Infrastructure"
              value={kubeCluster.infrastructureReady ? "Ready" : "Not ready"}
            />
            <DetailField
              label="Control plane"
              value={kubeCluster.controlPlaneReady ? "Ready" : "Not ready"}
            />
            <DetailField
              label="Endpoint"
              value={kubeCluster.endpoint ? <Code>{kubeCluster.endpoint}</Code> : "—"}
            />
          </SimpleGrid>
        </DetailSection>

        <DetailSection title="Control plane">
          {cp ? (
            <SimpleGrid cols={2} spacing="sm">
              <DetailField label="Kind" value={cp.kind} />
              <DetailField label="Name" value={<Code>{cp.name}</Code>} />
              <DetailField
                label="Version"
                value={cp.version ? <Code>{cp.version}</Code> : "—"}
              />
              <DetailField
                label="Initialized"
                value={cp.initialized == null ? "—" : cp.initialized ? "Yes" : "No"}
              />
              <DetailField
                label="Replicas"
                value={
                  <Text size="sm" ff="monospace">
                    {formatReplicaCounts(cp.replicas)}
                  </Text>
                }
              />
              <DetailField
                label="Ready"
                value={
                  <Text size="sm" ff="monospace">
                    {cp.replicas.ready} / {cp.replicas.desired}
                  </Text>
                }
              />
            </SimpleGrid>
          ) : (
            <Text size="sm" c="dimmed">
              No control plane reference on this Cluster.
            </Text>
          )}
        </DetailSection>
      </SimpleGrid>

      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md">
        <DetailSection title="Infrastructure">
          {infra ? (
            <SimpleGrid cols={2} spacing="sm">
              <DetailField label="Kind" value={infra.kind} />
              <DetailField label="Name" value={<Code>{infra.name}</Code>} />
              <DetailField label="Ready" value={infra.ready ? "Yes" : "No"} />
              <DetailField
                label="API Service"
                value={infra.controlPlaneServiceType ?? "—"}
              />
              <DetailField
                label="API hostname"
                value={
                  infra.controlPlaneHostname ? (
                    <Code>{infra.controlPlaneHostname}</Code>
                  ) : (
                    "—"
                  )
                }
              />
              <DetailField
                label="Load balancer"
                value={infra.loadBalancerIp ? <Code>{infra.loadBalancerIp}</Code> : "—"}
              />
            </SimpleGrid>
          ) : (
            <Text size="sm" c="dimmed">
              No infrastructure reference on this Cluster.
            </Text>
          )}
        </DetailSection>

        <DetailSection title="Network">
          {network ? (
            <SimpleGrid cols={2} spacing="sm">
              <DetailField
                label="Pod CIDRs"
                value={
                  network.podCidrs.length > 0 ? (
                    <Code>{network.podCidrs.join(", ")}</Code>
                  ) : (
                    "—"
                  )
                }
              />
              <DetailField
                label="Service CIDRs"
                value={
                  network.serviceCidrs.length > 0 ? (
                    <Code>{network.serviceCidrs.join(", ")}</Code>
                  ) : (
                    "—"
                  )
                }
              />
              <DetailField
                label="Service domain"
                value={network.serviceDomain ? <Code>{network.serviceDomain}</Code> : "—"}
              />
              <DetailField
                label="Multus"
                value={
                  network.attachments.length > 0 ? (
                    <Stack gap={4}>
                      {network.attachments.map((att) => {
                        const key = `${att.namespace}/${att.name}`;
                        if (att.vpc) {
                          return (
                            <ResourceLink
                              key={key}
                              to={vpcPath({
                                cluster: kubeCluster.cluster,
                                namespace: att.namespace,
                                name: att.name,
                              })}
                            >
                              {att.name}
                            </ResourceLink>
                          );
                        }
                        return (
                          <Code key={key}>
                            {att.namespace === kubeCluster.namespace ? att.name : key}
                          </Code>
                        );
                      })}
                    </Stack>
                  ) : (
                    "—"
                  )
                }
              />
            </SimpleGrid>
          ) : (
            <Text size="sm" c="dimmed">
              No cluster network configured.
            </Text>
          )}
        </DetailSection>
      </SimpleGrid>

      <DetailSection
        title={`Machine deployments (${kubeCluster.machineDeployments.length})`}
      >
        {kubeCluster.machineDeployments.length === 0 ? (
          <Text size="sm" c="dimmed">
            No MachineDeployments. Control-plane-only cluster, or workers are managed
            another way.
          </Text>
        ) : (
          <ResourceTable
            isEmpty={false}
            headers={["Name", "Phase", "Version", "Replicas", "Age"]}
          >
            {kubeCluster.machineDeployments.map((md) => (
              <Table.Tr key={md.name}>
                <Table.Td>
                  <Text size="sm" ff="monospace">
                    {md.name}
                  </Text>
                </Table.Td>
                <Table.Td>
                  <StatusBadge status={md.phase} />
                </Table.Td>
                <Table.Td>
                  <Text size="sm" ff="monospace" c={md.version ? undefined : "dimmed"}>
                    {md.version ?? "—"}
                  </Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm" ff="monospace">
                    {formatReplicaCounts(md.replicas)}
                  </Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm" c="dimmed">
                    {formatAge(md.age)}
                  </Text>
                </Table.Td>
              </Table.Tr>
            ))}
          </ResourceTable>
        )}
      </DetailSection>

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

      <ConditionsSection conditions={kubeCluster.conditions} />
    </Stack>
  );
}
