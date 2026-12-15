import { Alert, Select, Stack, Text, TextInput, Tooltip } from "@mantine/core";
import { IconSearch } from "@tabler/icons-react";
import { useMemo } from "react";
import type { Route } from "./+types/transit-gateways._index";
import { StatusBadge } from "~/ui/status-badge";
import {
  ConsolePaper,
  FilterBar,
  PageHeader,
  ResourceLink,
  ResourceTable,
  Table,
} from "~/ui";
import { formatAge, transitGatewayPath, transitGatewaysListPath } from "~/lib/format";
import { clusterFromRequest } from "~/lib/search-params";
import { matchesQuery, useListFilters } from "~/lib/use-list-filters";
import { listTransitGateways } from "~/transitgateways/transitgateways.server";
import { tracedLoader } from "~/lib/request-traces.server";

export function meta(_args: Route.MetaArgs) {
  return [{ title: "Transit Gateways · kmc" }];
}

export const loader = tracedLoader(async ({ request }: Route.LoaderArgs) => {
  return listTransitGateways(clusterFromRequest(request));
});

export default function TransitGatewaysPage({ loaderData }: Route.ComponentProps) {
  const { items, clusters } = loaderData;
  const { filters, qDraft, setQ, setFilter } = useListFilters();

  const phases = useMemo(() => {
    const set = new Set(items.map((t) => t.phase));
    return Array.from(set).sort();
  }, [items]);

  const filtered = useMemo(() => {
    return items.filter((t) => {
      if (filters.cluster && t.cluster !== filters.cluster) return false;
      if (filters.phase && t.phase !== filters.phase) return false;
      return matchesQuery(qDraft, [
        t.name,
        t.cluster,
        t.phase,
        t.cidr,
        t.vlanPool,
        t.vlan != null ? String(t.vlan) : "",
        t.qosDelay ?? "",
        ...(t.qosPaths ?? []).flatMap((p) => [...p.attachments, p.delay]),
      ]);
    });
  }, [items, filters.cluster, filters.phase, qDraft]);

  const unreachable = clusters.filter((c) => !c.reachable);

  return (
    <Stack gap="md">
      <PageHeader
        title="Transit Gateways"
        description={`${filtered.length} shown · ${items.length} total · cluster-scoped hub interconnecting routers`}
      />

      {unreachable.map((c) => (
        <Alert key={c.id} color="red" title={`${c.id}: unreachable`} variant="light">
          {c.error}
        </Alert>
      ))}

      <ConsolePaper>
        <FilterBar>
          <TextInput
            placeholder="Search name, CIDR, VLAN…"
            leftSection={<IconSearch size={14} />}
            value={qDraft}
            onChange={(e) => setQ(e.currentTarget.value)}
            style={{ flex: 1, minWidth: 200 }}
          />
          <Select
            placeholder="Cluster"
            clearable
            data={clusters.map((c) => c.id)}
            value={filters.cluster}
            onChange={(v) => setFilter("cluster", v)}
            w={180}
          />
          <Select
            placeholder="Phase"
            clearable
            data={phases}
            value={filters.phase}
            onChange={(v) => setFilter("phase", v)}
            w={160}
          />
        </FilterBar>

        <ResourceTable
          isEmpty={filtered.length === 0}
          emptyMessage="No TransitGateways. Apply a cluster-scoped CR to interconnect region routers."
          headers={[
            "Name",
            "Phase",
            "CIDR",
            "VLAN",
            "Delay",
            "Attachments",
            "Cluster",
            "Age",
          ]}
        >
          {filtered.map((t) => (
            <Table.Tr key={`${t.cluster}/${t.name}`}>
              <Table.Td>
                <ResourceLink to={transitGatewayPath(t)}>{t.name}</ResourceLink>
                {t.vlanPool && (
                  <Text size="xs" c="dimmed">
                    pool {t.vlanPool}
                  </Text>
                )}
              </Table.Td>
              <Table.Td>
                <ResourceLink
                  to={transitGatewaysListPath({
                    cluster: t.cluster,
                    phase: t.phase,
                  })}
                  underline="never"
                >
                  <StatusBadge status={t.phase} />
                </ResourceLink>
              </Table.Td>
              <Table.Td>
                <Text size="sm" ff="monospace" c={t.cidr ? undefined : "dimmed"}>
                  {t.cidr || "—"}
                </Text>
              </Table.Td>
              <Table.Td>
                <Text size="sm" ff="monospace" c={t.vlan ? undefined : "dimmed"}>
                  {t.vlan ?? "—"}
                </Text>
              </Table.Td>
              <Table.Td>
                {t.qosPaths && t.qosPaths.length > 0 ? (
                  <Text size="sm">
                    {t.qosPaths.length} path{t.qosPaths.length === 1 ? "" : "s"}
                    {t.qosDelay ? ` · def ${t.qosDelay}` : ""}
                  </Text>
                ) : t.qosDelay ? (
                  <Text size="sm">
                    {t.qosDelay}
                    {t.qosJitter ? ` ±${t.qosJitter}` : ""}
                  </Text>
                ) : (
                  <Text size="sm" c="dimmed">
                    —
                  </Text>
                )}
              </Table.Td>
              <Table.Td>
                <Text size="sm">
                  {t.readyCount} / {t.attachmentCount}
                </Text>
              </Table.Td>
              <Table.Td>
                <ResourceLink to={transitGatewaysListPath({ cluster: t.cluster })} dimmed>
                  {t.cluster}
                </ResourceLink>
              </Table.Td>
              <Table.Td>
                <Tooltip label={t.age || "unknown"}>
                  <Text size="sm" c="dimmed">
                    {formatAge(t.age)}
                  </Text>
                </Tooltip>
              </Table.Td>
            </Table.Tr>
          ))}
        </ResourceTable>
      </ConsolePaper>
    </Stack>
  );
}
