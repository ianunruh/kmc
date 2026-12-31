import { Alert, SimpleGrid, Stack, Text } from "@mantine/core";
import { useEffect, useState } from "react";
import { useFetcher } from "react-router";
import { formatBytes } from "~/lib/format";
import type { CacheMetricsSnapshot } from "~/lib/prometheus/cache-metrics.server";
import type { MetricSeries, MetricsRange } from "~/lib/prometheus/types";
import { useRefresh } from "~/lib/refresh";
import { DetailField, DetailSection } from "~/ui";
import { MetricsChart, MetricsRangeControl } from "~/ui/metrics-chart";
import { useChartCursor } from "~/ui/time-series-chart";
import { cachePath, type CacheId } from "./options";

const number = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 2 });
const rate = (v: number) => number(v) + "/s";
const percent = (v: number) => v.toFixed(1) + "%";
const bytesRate = (v: number) => formatBytes(v) + "/s";

export function CacheMetricsPanel({ cache }: { cache: CacheId }) {
  const cursor = useChartCursor();
  const [range, setRange] = useState<MetricsRange>("1h");
  const fetcher = useFetcher<CacheMetricsSnapshot>();
  const { lastRefreshedAt } = useRefresh();
  const url = `/api${cachePath(cache)}/metrics?range=${range}`;
  useEffect(() => {
    void fetcher.load(url);
    // oxlint-disable-next-line react/exhaustive-deps
  }, [url, lastRefreshedAt]);
  const data = fetcher.data?.range === range ? fetcher.data : undefined;
  const m = data && "metrics" in data ? data.metrics : undefined;
  const shared = { data, cursor };
  const current = (s: MetricSeries) => {
    const last = s.points.at(-1);
    return last && last.t === data?.end ? last.v : undefined;
  };
  const stat = (s: MetricSeries, format: (v: number) => string) => {
    const v = current(s);
    return v == null ? "—" : format(v);
  };
  return (
    <DetailSection
      title="Metrics"
      actions={<MetricsRangeControl value={range} onChange={setRange} />}
    >
      {!data ? (
        <Text size="sm" c="dimmed">
          Loading metrics…
        </Text>
      ) : !data.configured ? (
        <Text size="sm" c="dimmed">
          Prometheus is not configured for this cluster.
        </Text>
      ) : "error" in data ? (
        <Alert color="orange">{data.error}</Alert>
      ) : !m || data.empty ? (
        <Text size="sm" c="dimmed">
          No samples in this range. Check the exporter and ServiceMonitor.
        </Text>
      ) : (
        <Stack gap="md">
          {data.partial && (
            <Alert color="orange">
              Some queries failed. Showing the available metrics.
            </Alert>
          )}
          {current(m.up) === 0 ? (
            <Alert color="orange" title="Exporter cannot reach Valkey">
              Prometheus can scrape the exporter. Check its Valkey credentials and network
              access.
            </Alert>
          ) : (
            !data.partial &&
            current(m.up) == null && (
              <Alert color="orange">
                No recent exporter samples. The charts show historical data.
              </Alert>
            )
          )}
          {Object.values(m).some((s) => s !== m.up && s.points.length > 0) && (
            <>
              <SimpleGrid cols={{ base: 2, sm: 3, lg: 6 }}>
                <DetailField label="Memory used" value={stat(m.memory, formatBytes)} />
                <DetailField label="Clients" value={stat(m.clients, number)} />
                <DetailField label="Keys" value={stat(m.keys, number)} />
                <DetailField label="Commands" value={stat(m.commands, rate)} />
                <DetailField label="Hit rate" value={stat(m.ratio, percent)} />
                <DetailField label="Evictions" value={stat(m.evictions, rate)} />
              </SimpleGrid>
              <SimpleGrid cols={{ base: 1, lg: 2 }}>
                <MetricsChart
                  {...shared}
                  title="Memory"
                  series={
                    m.max.points.some((p) => p.v > 0) ? [m.memory, m.max] : [m.memory]
                  }
                  formatValue={formatBytes}
                />
                <MetricsChart
                  {...shared}
                  title="Commands"
                  series={[m.commands]}
                  formatValue={rate}
                />
                <MetricsChart
                  {...shared}
                  title="Key lookups"
                  series={[m.hits, m.misses]}
                  formatValue={rate}
                />
                <MetricsChart
                  {...shared}
                  title="Hit rate"
                  series={m.ratio.points.length ? [m.ratio] : []}
                  emptyLabel={
                    m.hits.points.length && m.misses.points.length
                      ? "No key lookups in this range"
                      : "Hit rate unavailable"
                  }
                  formatValue={percent}
                />
                <MetricsChart
                  {...shared}
                  title="Clients"
                  series={[m.clients]}
                  formatValue={number}
                />
                <MetricsChart
                  {...shared}
                  title="Keys"
                  series={[m.keys]}
                  formatValue={number}
                />
                <MetricsChart
                  {...shared}
                  title="Key removals"
                  series={[m.evictions, m.expired]}
                  formatValue={rate}
                />
                <MetricsChart
                  {...shared}
                  title="Network"
                  series={[m.input, m.output]}
                  formatValue={bytesRate}
                />
              </SimpleGrid>
            </>
          )}
        </Stack>
      )}
    </DetailSection>
  );
}
