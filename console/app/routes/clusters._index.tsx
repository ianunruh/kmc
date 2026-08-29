import { Alert, Select, Stack, Text, TextInput, Tooltip } from "@mantine/core";
import { IconSearch } from "@tabler/icons-react";
import { useMemo } from "react";
import type { Route } from "./+types/clusters._index";
import { StatusBadge } from "~/ui/status-badge";
import {
  ConsolePaper,
  FilterBar,
  PageHeader,
  ResourceLink,
  ResourceTable,
  Table,
} from "~/ui";
import {
  formatAge,
  formatReplicaCounts,
  kubeClusterPath,
  kubeClustersListPath,
} from "~/lib/format";
import { clusterFromRequest } from "~/lib/search-params";
import { matchesQuery, useListFilters } from "~/lib/use-list-filters";
import { listKubeClusters } from "~/clusters/clusters.server";
import { tracedLoader } from "~/lib/request-traces.server";

export function meta(_args: Route.MetaArgs) {
  return [{ title: "Clusters · kmc" }];
}

export const loader = tracedLoader(async ({ request }: Route.LoaderArgs) => {
  return listKubeClusters(clusterFromRequest(request));
});

export default function ClustersPage({ loaderData }: Route.ComponentProps) {
  const { items, clusters } = loaderData;
  const { filters, qDraft, setQ, setFilter } = useListFilters();

  const namespaces = useMemo(() => {
    const set = new Set(items.map((c) => c.namespace));
    return Array.from(set).sort();
  }, [items]);

  const statuses = useMemo(() => {
    const set = new Set(items.map((c) => c.status));
    return Array.from(set).sort();
  }, [items]);

  const filtered = useMemo(() => {
    return items.filter((c) => {
      if (filters.cluster && c.cluster !== filters.cluster) return false;
      if (filters.namespace && c.namespace !== filters.namespace) return false;
      if (filters.status && c.status !== filters.status) return false;
      return matchesQuery(qDraft, [
        c.name,
        c.namespace,
        c.cluster,
        c.status,
        c.phase,
        c.version,
        c.endpoint,
      ]);
    });
  }, [items, filters.cluster, filters.namespace, filters.status, qDraft]);

  const unreachable = clusters.filter((c) => !c.reachable);

  return (
    <Stack gap="md">
      <PageHeader
        title="Clusters"
        description={`${filtered.length} shown · ${items.length} total · Cluster API on KubeVirt`}
      />

      {unreachable.map((c) => (
        <Alert key={c.id} color="red" title={`${c.id}: unreachable`} variant="light">
          {c.error}
        </Alert>
      ))}

      <ConsolePaper>
        <FilterBar>
          <TextInput
            placeholder="Search name, namespace, version…"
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
            placeholder="Namespace"
            clearable
            searchable
            data={namespaces}
            value={filters.namespace}
            onChange={(v) => setFilter("namespace", v)}
            w={180}
          />
          <Select
            placeholder="Status"
            clearable
            data={statuses}
            value={filters.status}
            onChange={(v) => setFilter("status", v)}
            w={160}
          />
        </FilterBar>

        <ResourceTable
          isEmpty={filtered.length === 0}
          emptyMessage="No Cluster API clusters found."
          headers={[
            "Name",
            "Status",
            "Version",
            "Control plane",
            "Workers",
            "Cluster",
            "Namespace",
            "Age",
          ]}
        >
          {filtered.map((c) => (
            <Table.Tr key={`${c.cluster}/${c.namespace}/${c.name}`}>
              <Table.Td>
                <ResourceLink to={kubeClusterPath(c)}>{c.name}</ResourceLink>
                {c.endpoint && (
                  <Text size="xs" c="dimmed" ff="monospace" lineClamp={1}>
                    {c.endpoint}
                  </Text>
                )}
              </Table.Td>
              <Table.Td>
                <ResourceLink
                  to={kubeClustersListPath({
                    cluster: c.cluster,
                    status: c.status,
                  })}
                  underline="never"
                >
                  <StatusBadge status={c.status} />
                </ResourceLink>
              </Table.Td>
              <Table.Td>
                <Text size="sm" ff="monospace" c={c.version ? undefined : "dimmed"}>
                  {c.version ?? "—"}
                </Text>
              </Table.Td>
              <Table.Td>
                <Text size="sm" ff="monospace">
                  {formatReplicaCounts(c.controlPlane)}
                </Text>
              </Table.Td>
              <Table.Td>
                <Text size="sm" ff="monospace">
                  {formatReplicaCounts(c.workers)}
                </Text>
              </Table.Td>
              <Table.Td>
                <ResourceLink to={kubeClustersListPath({ cluster: c.cluster })} dimmed>
                  {c.cluster}
                </ResourceLink>
              </Table.Td>
              <Table.Td>
                <ResourceLink
                  to={kubeClustersListPath({
                    cluster: c.cluster,
                    namespace: c.namespace,
                  })}
                  dimmed
                >
                  {c.namespace}
                </ResourceLink>
              </Table.Td>
              <Table.Td>
                <Tooltip label={c.age || "unknown"}>
                  <Text size="sm" c="dimmed">
                    {formatAge(c.age)}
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
