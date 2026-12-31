import { Alert, Button, Select, Stack, Text, TextInput } from "@mantine/core";
import { IconPlus, IconSearch } from "@tabler/icons-react";
import { Link } from "react-router";
import type { Route } from "./+types/caches._index";
import { listCaches } from "~/caches/caches.server";
import { cacheDisplayName, cachePath, cachesListPath } from "~/caches/options";
import { pageTitle } from "~/lib/brand";
import { resourceListLoader } from "~/lib/resource-list.server";
import { matchesQuery, useListFilters } from "~/lib/use-list-filters";
import {
  ClusterFilter,
  ConsolePaper,
  FilterBar,
  PageHeader,
  RelativeTime,
  ResourceLink,
  ResourceStatus,
  ResourceTable,
  Table,
} from "~/ui";

export function meta() {
  return [{ title: pageTitle("Cache") }];
}
export const loader = resourceListLoader(listCaches);

export default function CacheList({ loaderData }: Route.ComponentProps) {
  const { items, clusters, errors, clusterFilter } = loaderData;
  const { filters, qDraft, setQ, setFilter } = useListFilters();
  const filtered = items.filter(
    (c) =>
      (!filters.namespace || c.namespace === filters.namespace) &&
      (!filters.status || filters.status === c.status) &&
      (!filters.owner || c.owner === filters.owner) &&
      matchesQuery(qDraft, [
        c.name,
        c.cluster,
        c.namespace,
        c.version,
        c.owner,
        c.app,
        c.source,
      ]),
  );
  return (
    <Stack gap="md">
      <PageHeader
        title="Cache"
        description={`${filtered.length} shown · ${items.length} total · Valkey`}
        actions={
          <Button
            component={Link}
            to="/caches/create"
            leftSection={<IconPlus size={16} />}
          >
            Create cache
          </Button>
        }
      />
      {clusters
        .filter((c) => !c.reachable)
        .map((c) => (
          <Alert key={c.id} color="red" title={c.id + " unreachable"}>
            {c.error}
          </Alert>
        ))}
      {errors.map((error) => (
        <Alert key={error} color="orange" title="Incomplete inventory">
          {error}
        </Alert>
      ))}
      <ConsolePaper>
        <FilterBar>
          <TextInput
            placeholder="Search namespace, app, version…"
            aria-label="Search caches"
            value={qDraft}
            onChange={(e) => setQ(e.currentTarget.value)}
            leftSection={<IconSearch size={14} />}
            style={{ flex: 1, minWidth: 190 }}
          />
          <ClusterFilter {...clusterFilter} />
          <Select
            clearable
            searchable
            placeholder="Namespace"
            aria-label="Namespace"
            data={[...new Set(items.map((c) => c.namespace))].sort()}
            value={filters.namespace}
            onChange={(v) => setFilter("namespace", v)}
            w={170}
          />
          <Select
            clearable
            placeholder="Ownership"
            aria-label="Ownership"
            data={["KMC", "GitOps", "External"]}
            value={filters.owner}
            onChange={(v) => setFilter("owner", v)}
            w={145}
          />
          <Select
            clearable
            placeholder="Status"
            aria-label="Status"
            data={[...new Set(items.map((c) => c.status))].sort()}
            value={filters.status}
            onChange={(v) => setFilter("status", v)}
            w={150}
          />
        </FilterBar>
        <ResourceTable
          headers={[
            "Cache",
            "Status",
            "Cluster",
            "Ownership",
            "Engine",
            "Persistence",
            "Age",
          ]}
          isEmpty={!filtered.length}
          emptyMessage="No caches match this view."
        >
          {filtered.map((c) => (
            <Table.Tr key={cachePath(c)}>
              <Table.Td>
                <ResourceLink to={cachePath(c)}>{cacheDisplayName(c)}</ResourceLink>
              </Table.Td>
              <Table.Td>
                <ResourceStatus resource={c} listPath={cachesListPath} />
              </Table.Td>
              <Table.Td>
                <ResourceLink to={cachesListPath({ cluster: c.cluster })} dimmed>
                  {c.cluster}
                </ResourceLink>
              </Table.Td>
              <Table.Td>
                {c.owner}
                {c.app && (
                  <Text size="xs" c="dimmed">
                    {c.app}
                  </Text>
                )}
              </Table.Td>
              <Table.Td>
                Valkey {c.version}
                <Text size="xs" c="dimmed">
                  {c.source}
                </Text>
              </Table.Td>
              <Table.Td>{c.persistence}</Table.Td>
              <Table.Td>
                <RelativeTime value={c.age} age />
              </Table.Td>
            </Table.Tr>
          ))}
        </ResourceTable>
      </ConsolePaper>
    </Stack>
  );
}
