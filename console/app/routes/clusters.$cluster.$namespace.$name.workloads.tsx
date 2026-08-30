import { Alert, Code, Select, SimpleGrid, Stack, Text, TextInput } from "@mantine/core";
import { IconSearch } from "@tabler/icons-react";
import { useMemo } from "react";
import type { Route } from "./+types/clusters.$cluster.$namespace.$name.workloads";
import {
  ClampedText,
  DetailField,
  DetailSection,
  FilterBar,
  ResourceTable,
  StatusBadge,
  Table,
} from "~/ui";
import { formatAge } from "~/lib/format";
import { matchesQuery, useListFilters } from "~/lib/use-list-filters";
import { listWorkloadWorkloads } from "~/clusters/workload.server";
import { tracedLoader } from "~/lib/request-traces.server";
import type { WorkloadClusterConnectError, WorkloadKind } from "~/lib/types";

const KINDS: WorkloadKind[] = [
  "Deployment",
  "StatefulSet",
  "DaemonSet",
  "Job",
  "CronJob",
];

export const loader = tracedLoader(async ({ params }: Route.LoaderArgs) => {
  const { cluster, namespace, name } = params;
  if (!cluster || !namespace || !name) {
    throw new Response("Missing path params", { status: 400 });
  }
  return listWorkloadWorkloads(cluster, namespace, name);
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

function readyLabel(kind: WorkloadKind, ready: number, desired: number) {
  if (kind === "CronJob") return `${ready} active`;
  return `${ready} / ${desired}`;
}

export default function ClusterWorkloadsTab({ loaderData }: Route.ComponentProps) {
  const { workloads, pods, problemPods, error, version, server } = loaderData;
  const { filters, qDraft, setQ, setFilter } = useListFilters();

  const namespaces = useMemo(() => {
    const set = new Set(workloads.map((w) => w.namespace));
    for (const p of problemPods) set.add(p.namespace);
    return Array.from(set).sort();
  }, [workloads, problemPods]);

  const kinds = useMemo(() => {
    const set = new Set(workloads.map((w) => w.kind));
    return KINDS.filter((k) => set.has(k));
  }, [workloads]);

  const filtered = useMemo(() => {
    return workloads.filter((w) => {
      if (filters.namespace && w.namespace !== filters.namespace) return false;
      if (filters.phase && w.kind !== filters.phase) return false;
      if (filters.status && w.status !== filters.status) return false;
      return matchesQuery(qDraft, [w.name, w.namespace, w.kind, w.schedule, w.status]);
    });
  }, [workloads, filters.namespace, filters.phase, filters.status, qDraft]);

  const filteredProblems = useMemo(() => {
    return problemPods.filter((p) => {
      if (filters.namespace && p.namespace !== filters.namespace) return false;
      return matchesQuery(qDraft, [p.name, p.namespace, p.phase, p.reason, p.message]);
    });
  }, [problemPods, filters.namespace, qDraft]);

  const statuses = useMemo(() => {
    return Array.from(new Set(workloads.map((w) => w.status))).sort();
  }, [workloads]);

  const notReady = filtered.filter((w) => !w.ready).length;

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
              label="Workloads"
              value={
                <Text size="sm" ff="monospace">
                  {workloads.length}
                  {notReady > 0 ? ` · ${notReady} not ready` : ""}
                </Text>
              }
            />
            <DetailField
              label="Pods"
              value={
                <Text size="sm" ff="monospace">
                  {pods.running} running
                  {pods.pending ? ` · ${pods.pending} pending` : ""}
                  {pods.failed ? ` · ${pods.failed} failed` : ""}
                  {pods.total ? ` · ${pods.total} total` : ""}
                </Text>
              }
            />
            <DetailField label="API" value={server ? <Code>{server}</Code> : "—"} />
          </SimpleGrid>
        </DetailSection>
      )}

      <DetailSection title={`Workloads (${filtered.length})`}>
        <FilterBar>
          <TextInput
            placeholder="Search name, namespace, kind…"
            leftSection={<IconSearch size={14} />}
            value={qDraft}
            onChange={(e) => setQ(e.currentTarget.value)}
            style={{ flex: 1, minWidth: 200 }}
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
            placeholder="Kind"
            clearable
            data={kinds}
            value={filters.phase}
            onChange={(v) => setFilter("phase", v)}
            w={160}
          />
          <Select
            placeholder="Status"
            clearable
            data={statuses}
            value={filters.status}
            onChange={(v) => setFilter("status", v)}
            w={150}
          />
        </FilterBar>
        <ResourceTable
          isEmpty={filtered.length === 0}
          emptyMessage={
            error
              ? "Live workloads unavailable."
              : "No Deployments, StatefulSets, DaemonSets, Jobs, or CronJobs."
          }
          minWidth={880}
          headers={["Name", "Kind", "Namespace", "Status", "Ready", "Age"]}
        >
          {filtered.map((w) => (
            <Table.Tr key={`${w.kind}/${w.namespace}/${w.name}`}>
              <Table.Td>
                <Text size="sm" ff="monospace">
                  {w.name}
                </Text>
                {w.schedule && (
                  <Text size="xs" c="dimmed" ff="monospace">
                    {w.schedule}
                  </Text>
                )}
                {w.message && (
                  <ClampedText size="xs" c="dimmed" mt={4} maw={320} lineClamp={2}>
                    {w.message}
                  </ClampedText>
                )}
              </Table.Td>
              <Table.Td>
                <Text size="sm">{w.kind}</Text>
              </Table.Td>
              <Table.Td>
                <Text size="sm" ff="monospace">
                  {w.namespace}
                </Text>
              </Table.Td>
              <Table.Td>
                <StatusBadge status={w.status} />
              </Table.Td>
              <Table.Td>
                <Text size="sm" ff="monospace">
                  {readyLabel(w.kind, w.readyReplicas, w.desiredReplicas)}
                </Text>
              </Table.Td>
              <Table.Td>
                <Text size="sm" c="dimmed">
                  {formatAge(w.age)}
                </Text>
              </Table.Td>
            </Table.Tr>
          ))}
        </ResourceTable>
      </DetailSection>

      {filteredProblems.length > 0 && (
        <DetailSection title={`Problem pods (${filteredProblems.length})`}>
          <ResourceTable
            isEmpty={false}
            minWidth={800}
            headers={["Name", "Namespace", "Phase", "Node", "Reason", "Age"]}
          >
            {filteredProblems.map((p) => (
              <Table.Tr key={`${p.namespace}/${p.name}`}>
                <Table.Td>
                  <Text size="sm" ff="monospace">
                    {p.name}
                  </Text>
                  {p.message && (
                    <ClampedText size="xs" c="dimmed" mt={4} maw={320} lineClamp={2}>
                      {p.message}
                    </ClampedText>
                  )}
                </Table.Td>
                <Table.Td>
                  <Text size="sm" ff="monospace">
                    {p.namespace}
                  </Text>
                </Table.Td>
                <Table.Td>
                  <StatusBadge status={p.phase} />
                </Table.Td>
                <Table.Td>
                  <Text size="sm" c={p.nodeName ? undefined : "dimmed"}>
                    {p.nodeName ?? "—"}
                  </Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm" c={p.reason ? undefined : "dimmed"}>
                    {p.reason ?? "—"}
                  </Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm" c="dimmed">
                    {formatAge(p.age)}
                  </Text>
                </Table.Td>
              </Table.Tr>
            ))}
          </ResourceTable>
        </DetailSection>
      )}
    </Stack>
  );
}
