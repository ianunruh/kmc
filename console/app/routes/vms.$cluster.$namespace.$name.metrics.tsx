import { Alert, Group, SimpleGrid, Stack, Text } from "@mantine/core";
import { useState } from "react";
import type { MetricsRange, VmMetricsSnapshot } from "~/lib/prometheus/types";
import { MetricsRangeControl, MetricsChart } from "~/ui/metrics-chart";
import { useChartCursor } from "~/ui/time-series-chart";
import { formatBytes, formatCores, useVmMetrics } from "~/vms/vm-metrics";

function formatBytesPerSec(v: number): string {
  return `${formatBytes(v)}/s`;
}

function VmCharts({ data }: { data: VmMetricsSnapshot }) {
  const { charts } = data;
  const cursor = useChartCursor();
  const memoryUsage =
    charts.memory.find((line) => line.id === "used") ??
    charts.memory.find((line) => line.id === "resident");
  const shared = { data, cursor };

  return (
    <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md">
      {charts.cpu.length > 0 && (
        <MetricsChart
          {...shared}
          title="CPU"
          series={charts.cpu}
          formatValue={(v) => `${formatCores(v)} cores`}
          peak={charts.cpu[0]}
        />
      )}
      {charts.memory.length > 0 && (
        <MetricsChart
          {...shared}
          title="Memory"
          series={charts.memory}
          formatValue={formatBytes}
          peak={memoryUsage}
        />
      )}
      {charts.network.length > 0 && (
        <MetricsChart
          {...shared}
          title="Network"
          series={charts.network}
          formatValue={formatBytesPerSec}
          peak="total"
        />
      )}
      {charts.disk.length > 0 && (
        <MetricsChart
          {...shared}
          title="Disk"
          series={charts.disk}
          formatValue={formatBytesPerSec}
          peak="total"
        />
      )}
    </SimpleGrid>
  );
}

export default function VmMetricsTab() {
  const [range, setRange] = useState<MetricsRange>("1h");
  const { data, loading, prometheusConfigured } = useVmMetrics(range);
  if (!prometheusConfigured || (data && !data.configured)) {
    return (
      <Text c="dimmed" size="sm">
        Metrics are unavailable for this cluster.
      </Text>
    );
  }

  return (
    <Stack gap="md">
      <Group justify="space-between" align="center" gap="sm">
        <Text size="sm" c="dimmed" role="status">
          {loading
            ? data
              ? "Refreshing…"
              : "Loading metrics…"
            : data?.current.node
              ? `Node ${data.current.node}`
              : null}
        </Text>
        <MetricsRangeControl value={range} onChange={setRange} />
      </Group>

      {data?.error && (
        <Alert color="red" variant="light" title="Prometheus error">
          {data.error}
        </Alert>
      )}
      {data?.empty && !data.error && (
        <Text size="sm" c="dimmed">
          No metrics for this time range.
        </Text>
      )}
      {data && !data.empty && <VmCharts data={data} />}
    </Stack>
  );
}
