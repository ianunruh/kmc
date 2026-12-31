import { SimpleGrid, Stack } from "@mantine/core";
import { CacheMetricsPanel } from "~/caches/cache-metrics-panel";
import { useCache } from "~/caches/use-cache";
import {
  ConditionsSection,
  CopyableValue,
  DetailField,
  DetailSection,
  ResourceTable,
  StatusBadge,
  Table,
} from "~/ui";

export default function CacheOverview() {
  const c = useCache();
  return (
    <Stack gap="md">
      <DetailSection title="Configuration">
        <SimpleGrid cols={{ base: 1, sm: 2, lg: 4 }} spacing="md">
          <DetailField
            label="Service"
            value={<CopyableValue value={`${c.host}:${c.port}`} />}
          />
          <DetailField label="Deployment" value={`${c.topology} · ${c.source}`} />
          <DetailField
            label="Persistence"
            value={[c.persistence, c.storage, c.storageClass].filter(Boolean).join(" · ")}
          />
          <DetailField
            label="Monitoring"
            value={
              c.monitored
                ? c.kind === "Valkey"
                  ? "ServiceMonitor"
                  : "Exporter"
                : "Not configured"
            }
          />
          <DetailField
            label="Cache size"
            value={[c.size, c.maxmemory].filter(Boolean).join(" · ") || undefined}
          />
          <DetailField label="Eviction policy" value={c.eviction} />
          <DetailField label="Container memory limit" value={c.memoryLimit} />
          <DetailField label="Image" value={c.image} />
        </SimpleGrid>
      </DetailSection>
      <CacheMetricsPanel key={c.uid} cache={c} />
      {!!c.nodes.length && (
        <DetailSection title="Nodes">
          <ResourceTable
            headers={["Pod", "Role", "Host", "Reachability"]}
            isEmpty={false}
            emptyMessage="No nodes"
          >
            {c.nodes.map((n) => (
              <Table.Tr key={n.name}>
                <Table.Td>{n.name}</Table.Td>
                <Table.Td>{n.role}</Table.Td>
                <Table.Td>{n.host}</Table.Td>
                <Table.Td>
                  <StatusBadge
                    status={
                      n.reachable == null ? "Unknown" : n.reachable ? "Ready" : "NotReady"
                    }
                  />
                </Table.Td>
              </Table.Tr>
            ))}
          </ResourceTable>
        </DetailSection>
      )}
      <ConditionsSection conditions={c.conditions} />
    </Stack>
  );
}
