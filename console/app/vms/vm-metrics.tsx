import { Text } from "@mantine/core";
import { useEffect } from "react";
import { useFetcher } from "react-router";
import { vmPath } from "~/lib/format";
import type { MetricsRange, VmMetricsSnapshot } from "~/lib/prometheus/types";
import { useVmDetail } from "./vm-detail-shared";

export function useVmMetrics(view: MetricsRange | "summary") {
  const { vm, prometheusConfigured } = useVmDetail();
  const query = view === "summary" ? "view=summary" : `range=${view}`;
  const url = `/api${vmPath(vm)}/metrics?${query}`;
  const { data, load, state } = useFetcher<VmMetricsSnapshot>({ key: url });

  // The console's global revalidation also refreshes active fetcher loads.
  useEffect(() => {
    if (prometheusConfigured) void load(url);
  }, [load, prometheusConfigured, url]);

  return { data, prometheusConfigured, loading: !data || state === "loading" };
}

export function formatCores(v: number): string {
  if (v === 0) return "0";
  if (v < 0.01) return `${(v * 1000).toFixed(1)}m`;
  if (v < 10) return v.toFixed(3);
  return v.toFixed(2);
}

export function formatBytes(v: number): string {
  const abs = Math.abs(v);
  if (abs < 1024) return `${v.toFixed(0)} B`;
  if (abs < 1024 ** 2) return `${(v / 1024).toFixed(1)} KiB`;
  if (abs < 1024 ** 3) return `${(v / 1024 ** 2).toFixed(1)} MiB`;
  if (abs < 1024 ** 4) return `${(v / 1024 ** 3).toFixed(2)} GiB`;
  return `${(v / 1024 ** 4).toFixed(2)} TiB`;
}

export function usageLabels(current: VmMetricsSnapshot["current"]) {
  const memory = current.memoryUsedBytes ?? current.memoryResidentBytes;
  return {
    cpu: current.cpuCores != null ? `${formatCores(current.cpuCores)} cores` : undefined,
    memory: memory != null ? formatBytes(memory) : undefined,
  };
}

export function MetricValue({ value }: { value: string }) {
  return (
    <Text size="lg" fw={600} style={{ fontVariantNumeric: "tabular-nums" }}>
      {value}
    </Text>
  );
}
