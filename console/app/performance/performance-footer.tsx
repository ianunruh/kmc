import { ActionIcon, Badge, Box, Button, Popover, Stack, Text } from "@mantine/core";
import { IconActivityHeartbeat, IconReload } from "@tabler/icons-react";
import { useEffect, useSyncExternalStore } from "react";
import { useLocation, useMatches } from "react-router";
import { useRefresh } from "~/lib/refresh";
import {
  formatPerformanceDuration,
  pagePerformanceStore,
  recordPageCommit,
  type BrowserPerformanceMetric,
  type ServerPerformanceMetric,
} from "./page-performance";

export function PerformanceFooter() {
  const { key } = useLocation();
  const matches = useMatches();
  const { refreshNow, isRefreshing } = useRefresh();
  const snapshot = useSyncExternalStore(
    pagePerformanceStore.subscribe,
    pagePerformanceStore.getSnapshot,
    pagePerformanceStore.getServerSnapshot,
  );
  useEffect(recordPageCommit, [key, matches]);

  const metrics = snapshot?.serverMetrics ?? [];
  return (
    <>
      <Button
        color="gray"
        leftSection={<IconReload size={15} stroke={1.8} />}
        size="compact-xs"
        variant="subtle"
        onClick={refreshNow}
        loading={isRefreshing}
      >
        Refresh now
      </Button>
      <Popover
        position="top-end"
        shadow="md"
        width="min(600px, calc(100vw - 2rem))"
        withArrow
      >
        <Popover.Target>
          <ActionIcon
            aria-label="Show page performance details"
            title={
              snapshot
                ? snapshot.headline +
                  " in " +
                  formatPerformanceDuration(snapshot.overallMs)
                : "Page performance"
            }
            color="gray"
            size={30}
            variant="subtle"
          >
            <IconActivityHeartbeat size={16} stroke={1.8} />
          </ActionIcon>
        </Popover.Target>
        <Popover.Dropdown>
          <Stack className="kmc-performance-details" gap="md" tabIndex={0}>
            <Box>
              <Text fw={700} size="sm">
                Page performance
              </Text>
              {snapshot && (
                <Text size="xs">
                  {snapshot.headline} in {formatPerformanceDuration(snapshot.overallMs)}
                </Text>
              )}
              <Text c="dimmed" size="xs">
                {snapshot?.contextLabel ?? "Waiting for the page to settle"}
              </Text>
            </Box>
            {snapshot ? (
              <>
                <MetricGroup label="Browser" metrics={snapshot.browserMetrics} />
                <MetricGroup
                  label="Server"
                  metrics={metrics.filter(({ name }) =>
                    ["server", "ssr", "omitted"].includes(name),
                  )}
                />
                <MetricGroup
                  label="Routes"
                  metrics={metrics.filter(
                    ({ name }) => name === "loader" || name === "action",
                  )}
                />
                <MetricGroup
                  label="API calls"
                  metrics={metrics.filter(({ name }) => name === "api")}
                />
                <Text c="dimmed" size="xs">
                  Timings can overlap, so detail rows do not add up to the overall time.
                </Text>
              </>
            ) : (
              <Text c="dimmed" size="sm">
                Timing details will appear after hydration and the first browser paint.
              </Text>
            )}
          </Stack>
        </Popover.Dropdown>
      </Popover>
    </>
  );
}

type Metric = ServerPerformanceMetric | BrowserPerformanceMetric;

const prefixes: Record<string, string> = {
  ssr: "SSR",
  loader: "Loader",
  action: "Action",
};

function metricLabel(metric: Metric) {
  if ("label" in metric) return metric.label;
  if (metric.name === "server") return "Request";
  if (metric.name === "omitted") return `${metric.description} omitted`;
  const prefix = prefixes[metric.name];
  return prefix ? `${prefix} · ${metric.description}` : metric.description;
}

function statusColor(status: number | "error") {
  if (status === "error" || status >= 500) return "red";
  if (status >= 400) return "orange";
  if (status >= 300) return "yellow";
  return "green";
}

function MetricGroup({ label, metrics }: { label: string; metrics: Metric[] }) {
  if (!metrics.length) return null;
  return (
    <Stack gap={5}>
      <Text c="dimmed" fw={700} size="xs" tt="uppercase">
        {label}
      </Text>
      {metrics.map((metric, index) => {
        const title = metricLabel(metric);
        const status = "status" in metric ? metric.status : undefined;
        const code = ["api", "loader", "action"].includes(metric.name);
        return (
          <div key={index} className="kmc-performance-row">
            <Text size="xs" ff={code ? "monospace" : undefined} title={title}>
              {title}
            </Text>
            {status !== undefined && (
              <Badge color={statusColor(status)} size="xs" variant="light">
                {status}
              </Badge>
            )}
            {metric.name !== "omitted" && (
              <Text className="kmc-performance-value" ff="monospace" fw={600} size="xs">
                {formatPerformanceDuration(metric.durationMs)}
              </Text>
            )}
          </div>
        );
      })}
    </Stack>
  );
}
