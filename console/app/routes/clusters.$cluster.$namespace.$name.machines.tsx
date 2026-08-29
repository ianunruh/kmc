import { Badge, Text } from "@mantine/core";
import { useRouteLoaderData } from "react-router";
import type { loader as detailLoader } from "./clusters.$cluster.$namespace.$name";
import {
  ClampedText,
  DetailSection,
  ResourceLink,
  ResourceTable,
  StatusBadge,
  Table,
} from "~/ui";
import { formatAge, vmPath } from "~/lib/format";

const LAYOUT_ID = "routes/clusters.$cluster.$namespace.$name";

export default function ClusterMachinesTab() {
  const { kubeCluster } = useRouteLoaderData(LAYOUT_ID) as Awaited<
    ReturnType<typeof detailLoader>
  >;

  return (
    <DetailSection title={`Machines (${kubeCluster.machines.length})`}>
      <ResourceTable
        isEmpty={kubeCluster.machines.length === 0}
        emptyMessage="No Machines for this cluster."
        minWidth={960}
        headers={[
          "Name",
          "Role",
          "Phase",
          "Version",
          "Size",
          "VM",
          "Node",
          "Age",
          "Message",
        ]}
      >
        {kubeCluster.machines.map((m) => (
          <Table.Tr key={m.name}>
            <Table.Td>
              <Text size="sm" ff="monospace">
                {m.name}
              </Text>
            </Table.Td>
            <Table.Td>
              <Badge
                size="sm"
                variant="light"
                color={m.role === "control-plane" ? "violet" : "gray"}
              >
                {m.role === "control-plane" ? "control plane" : "worker"}
              </Badge>
              {m.deploymentName && (
                <Text size="xs" c="dimmed" lineClamp={1}>
                  {m.deploymentName}
                </Text>
              )}
            </Table.Td>
            <Table.Td>
              <StatusBadge status={m.phase} />
            </Table.Td>
            <Table.Td>
              <Text size="sm" ff="monospace" c={m.version ? undefined : "dimmed"}>
                {m.version ?? "—"}
              </Text>
            </Table.Td>
            <Table.Td>
              <Text size="sm" c={m.size ? undefined : "dimmed"}>
                {m.size ?? "—"}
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
                  {m.vmStatus ? (
                    <Text span size="xs" c="dimmed">
                      {" "}
                      · {m.vmStatus}
                    </Text>
                  ) : null}
                </ResourceLink>
              ) : (
                <Text size="sm" c="dimmed">
                  —
                </Text>
              )}
            </Table.Td>
            <Table.Td>
              <Text size="sm" c={m.nodeName ? undefined : "dimmed"}>
                {m.nodeName ?? "—"}
              </Text>
            </Table.Td>
            <Table.Td>
              <Text size="sm" c="dimmed">
                {formatAge(m.age)}
              </Text>
            </Table.Td>
            <Table.Td>
              <ClampedText size="sm" c="dimmed" maw={280} lineClamp={2}>
                {m.message ?? "—"}
              </ClampedText>
            </Table.Td>
          </Table.Tr>
        ))}
      </ResourceTable>
    </DetailSection>
  );
}
