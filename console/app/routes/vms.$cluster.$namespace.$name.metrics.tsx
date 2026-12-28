import { Alert, Group, SimpleGrid, Stack, Text } from "@mantine/core";
import { useState } from "react";
import type {
  MetricSeries,
  MetricsRange,
  VmMetricsSnapshot,
} from "~/lib/prometheus/types";
import { MetricsRangeControl, TimeSeriesChart } from "~/vms/time-series-chart";
import {
  formatBytes,
  formatCores,
  MetricValue,
  usageLabels,
  useVmMetrics,
} from "~/vms/vm-metrics";

function formatBytesPerSec(v: number): string {
  return `${formatBytes(v)}/s`;
}

function MetricChart({
  label,
  value,
  hint,
  series,
  range,
  formatValue,
}: {
  label: string;
  value?: string;
  hint?: string;
  series: MetricSeries[];
  range: MetricsRange;
  formatValue: (value: number) => string;
}) {
  if (!series.length) return null;
  return (
    <Stack gap="xs">
      <Group justify="space-between" align="flex-end" gap="xs">
        <div>
          <Text size="sm" fw={600} mb={4}>
            {label}
          </Text>
          {value && <MetricValue value={value} />}
        </div>
        {hint && (
          <Text size="sm" c="dark.1">
            {hint}
          </Text>
        )}
      </Group>
      <TimeSeriesChart series={series} formatValue={formatValue} range={range} />
    </Stack>
  );
}

function VmCharts({ data }: { data: VmMetricsSnapshot }) {
  const { current, charts, range } = data;
  const { cpu, memory } = usageLabels(current);
  const memHint =
    current.memoryDomainBytes != null && memory
      ? `of ${formatBytes(current.memoryDomainBytes)} domain`
      : current.memoryResidentBytes != null && current.memoryUsedBytes != null
        ? `RSS ${formatBytes(current.memoryResidentBytes)}`
        : undefined;
  const rx = current.networkReceiveBytesPerSec;
  const tx = current.networkTransmitBytesPerSec;
  const read = current.diskReadBytesPerSec;
  const write = current.diskWriteBytesPerSec;

  return (
    <SimpleGrid cols={{ base: 1, md: 2 }} spacing="xl" verticalSpacing="xl">
      <MetricChart
        label="CPU"
        value={cpu}
        series={charts.cpu}
        range={range}
        formatValue={(v) => `${formatCores(v)}c`}
      />
      <MetricChart
        label="Memory"
        value={memory}
        hint={memHint}
        series={charts.memory}
        range={range}
        formatValue={formatBytes}
      />
      <MetricChart
        label="Network"
        value={formatBytesPerSec((rx ?? 0) + (tx ?? 0))}
        hint={
          rx != null && tx != null
            ? `↓ ${formatBytesPerSec(rx)}  ↑ ${formatBytesPerSec(tx)}`
            : undefined
        }
        series={charts.network}
        range={range}
        formatValue={formatBytesPerSec}
      />
      <MetricChart
        label="Disk"
        value={formatBytesPerSec((read ?? 0) + (write ?? 0))}
        hint={
          read != null && write != null
            ? `R ${formatBytesPerSec(read)}  W ${formatBytesPerSec(write)}`
            : undefined
        }
        series={charts.disk}
        range={range}
        formatValue={formatBytesPerSec}
      />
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
