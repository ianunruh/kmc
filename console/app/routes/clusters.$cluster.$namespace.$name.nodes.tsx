import { Alert, Badge, Code, SimpleGrid, Stack, Text } from "@mantine/core";
import { useRouteLoaderData } from "react-router";
import type { Route } from "./+types/clusters.$cluster.$namespace.$name.nodes";
import type { loader as detailLoader } from "./clusters.$cluster.$namespace.$name";
import {
  ClampedText,
  DetailField,
  DetailSection,
  ResourceLink,
  ResourceTable,
  StatusBadge,
  Table,
} from "~/ui";
import { formatAge, vmPath } from "~/lib/format";
import { listWorkloadNodes } from "~/clusters/workload.server";
import { tracedLoader } from "~/lib/request-traces.server";
import type { KubeClusterMachine, WorkloadClusterConnectError } from "~/lib/types";

const LAYOUT_ID = "routes/clusters.$cluster.$namespace.$name";

export const loader = tracedLoader(async ({ params }: Route.LoaderArgs) => {
  const { cluster, namespace, name } = params;
  if (!cluster || !namespace || !name) {
    throw new Response("Missing path params", { status: 400 });
  }
  return listWorkloadNodes(cluster, namespace, name);
});

function errorTitle(kind: WorkloadClusterConnectError["kind"]): string {
  switch (kind) {
    case "forbidden":
      return "Kubeconfig secret forbidden";
    case "not-found":
      return "Kubeconfig secret missing";
    case "invalid":
      return "Invalid kubeconfig";
    default:
      return "Workload API unreachable";
  }
}

export default function ClusterNodesTab({ loaderData }: Route.ComponentProps) {
  const { kubeCluster } = useRouteLoaderData(LAYOUT_ID) as Awaited<
    ReturnType<typeof detailLoader>
  >;
  const { nodes, error, version, server } = loaderData;
  const machinesByNode = new Map<string, KubeClusterMachine>();
  for (const m of kubeCluster.machines) {
    if (m.nodeName) machinesByNode.set(m.nodeName, m);
  }
  const missingMachines = error
    ? []
    : kubeCluster.machines.filter((m) => {
        if (!m.nodeName) return false;
        return !nodes.some((n) => n.name === m.nodeName);
      });
  const readyCount = nodes.filter((n) => n.ready).length;

  return (
    <Stack gap="md">
      {error && (
        <Alert
          color={error.kind === "forbidden" ? "yellow" : "red"}
          variant="light"
          title={errorTitle(error.kind)}
        >
          {error.message}
        </Alert>
      )}

      {!error && (
        <DetailSection title="Live cluster">
          <SimpleGrid cols={{ base: 2, md: 4 }} spacing="sm">
            <DetailField
              label="Kubernetes"
              value={version ? <Code>{version}</Code> : "—"}
            />
            <DetailField
              label="Nodes ready"
              value={
                <Text size="sm" ff="monospace">
                  {readyCount} / {nodes.length}
                </Text>
              }
            />
            <DetailField label="API" value={server ? <Code>{server}</Code> : "—"} />
            <DetailField
              label="CAPI version"
              value={kubeCluster.version ? <Code>{kubeCluster.version}</Code> : "—"}
            />
          </SimpleGrid>
        </DetailSection>
      )}

      <DetailSection title={`Nodes (${nodes.length})`}>
        <ResourceTable
          isEmpty={nodes.length === 0}
          emptyMessage={
            error
              ? "Live nodes unavailable."
              : "No Nodes reported by the guest apiserver."
          }
          minWidth={960}
          headers={[
            "Name",
            "Status",
            "Roles",
            "Version",
            "CPU",
            "Memory",
            "Internal IP",
            "Machine / VM",
            "Age",
          ]}
        >
          {nodes.map((n) => {
            const machine = machinesByNode.get(n.name);
            return (
              <Table.Tr key={n.name}>
                <Table.Td>
                  <Text size="sm" ff="monospace">
                    {n.name}
                  </Text>
                  {n.osImage && (
                    <Text size="xs" c="dimmed" lineClamp={1}>
                      {n.osImage}
                    </Text>
                  )}
                </Table.Td>
                <Table.Td>
                  <StatusBadge status={n.status} />
                  {n.message && (
                    <ClampedText size="xs" c="dimmed" mt={4} maw={220} lineClamp={2}>
                      {n.message}
                    </ClampedText>
                  )}
                </Table.Td>
                <Table.Td>
                  {n.roles.length === 0 ? (
                    <Text size="sm" c="dimmed">
                      worker
                    </Text>
                  ) : (
                    <Stack gap={4}>
                      {n.roles.map((role) => (
                        <Badge
                          key={role}
                          size="sm"
                          variant="light"
                          color={
                            role === "control-plane" || role === "master"
                              ? "violet"
                              : "gray"
                          }
                        >
                          {role}
                        </Badge>
                      ))}
                    </Stack>
                  )}
                </Table.Td>
                <Table.Td>
                  <Text
                    size="sm"
                    ff="monospace"
                    c={n.kubeletVersion ? undefined : "dimmed"}
                  >
                    {n.kubeletVersion ?? "—"}
                  </Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm" ff="monospace" c={n.cpu ? undefined : "dimmed"}>
                    {n.cpu ?? "—"}
                  </Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm" ff="monospace" c={n.memory ? undefined : "dimmed"}>
                    {n.memory ?? "—"}
                  </Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm" ff="monospace" c={n.internalIp ? undefined : "dimmed"}>
                    {n.internalIp ?? "—"}
                  </Text>
                </Table.Td>
                <Table.Td>
                  {machine?.vmName && machine.vmNamespace ? (
                    <ResourceLink
                      to={vmPath({
                        cluster: machine.cluster,
                        namespace: machine.vmNamespace,
                        name: machine.vmName,
                      })}
                    >
                      {machine.vmName}
                    </ResourceLink>
                  ) : machine ? (
                    <Text size="sm" ff="monospace">
                      {machine.name}
                    </Text>
                  ) : (
                    <Text size="sm" c="dimmed">
                      —
                    </Text>
                  )}
                </Table.Td>
                <Table.Td>
                  <Text size="sm" c="dimmed">
                    {formatAge(n.age)}
                  </Text>
                </Table.Td>
              </Table.Tr>
            );
          })}
        </ResourceTable>
      </DetailSection>

      {missingMachines.length > 0 && (
        <DetailSection title={`Machines without a live node (${missingMachines.length})`}>
          <ResourceTable
            isEmpty={false}
            headers={["Machine", "Phase", "Node", "VM", "Message"]}
          >
            {missingMachines.map((m) => (
              <Table.Tr key={m.name}>
                <Table.Td>
                  <Text size="sm" ff="monospace">
                    {m.name}
                  </Text>
                </Table.Td>
                <Table.Td>
                  <StatusBadge status={m.phase} />
                </Table.Td>
                <Table.Td>
                  <Text size="sm" ff="monospace" c="dimmed">
                    {m.nodeName}
                  </Text>
                </Table.Td>
                <Table.Td>
                  {m.vmName && m.vmNamespace ? (
                    <ResourceLink
                      to={vmPath({
                        cluster: m.cluster,
                        namespace: m.vmNamespace,
                        name: m.vmName,
                      })}
                    >
                      {m.vmName}
                    </ResourceLink>
                  ) : (
                    <Text size="sm" c="dimmed">
                      —
                    </Text>
                  )}
                </Table.Td>
                <Table.Td>
                  <ClampedText size="sm" c="dimmed" maw={280} lineClamp={2}>
                    {m.message ?? "Node not reported by the guest apiserver."}
                  </ClampedText>
                </Table.Td>
              </Table.Tr>
            ))}
          </ResourceTable>
        </DetailSection>
      )}
    </Stack>
  );
}
