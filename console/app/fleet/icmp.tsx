import { useState } from "react";
import type { Probe } from "./model";
import { TrendPanel } from "./trend";
import { fmt, Grid, type Scope } from "./ui";

function errorRate({ failed, probes }: Probe) {
  if (failed == null || !probes) return "—";
  const rate = (100 * failed) / probes;
  return rate > 0 && rate < 0.01 ? "<0.01%" : fmt(rate, 2) + "%";
}

export function ProbeTable({
  heading,
  paths,
}: {
  heading: string;
  paths: (Probe & { label: string })[];
}) {
  return (
    <Grid
      head={[heading, "Latest probe", "Latest RTT", "Failed / total", "Error rate"]}
      rows={paths.map((p) => [
        <>
          <b>{p.label}</b>
          <small>{p.instance}</small>
        </>,
        p.success == null ? (
          <span className="fl-muted">No data</span>
        ) : (
          <span className={p.success ? "fl-tag" : "fl-tag fl-critical"}>
            {p.success ? "Success" : "Failed"}
          </span>
        ),
        p.rtt == null ? "—" : fmt(p.rtt, 0) + " ms",
        p.failed == null ? "—" : fmt(p.failed, 0) + " / " + fmt(p.probes, 0),
        <b key="error-rate" className={p.failed ? "fl-warn" : undefined}>
          {errorRate(p)}
        </b>,
      ])}
    />
  );
}

// All charts in a view inspect the same interval.
export function useProbeChart(scope: Scope) {
  const cursor = useState<number | null>(null);
  return function chart(
    group: (Probe & { name: string })[],
    title: string,
    metric: "latency" | "errors",
    covered = true,
  ) {
    const errors = metric === "errors";
    const lines = group.map((p) => ({ name: p.name, a: p[metric] }));
    return (
      <TrendPanel
        scope={scope}
        title={title + (errors ? " error rate" : " latency")}
        unit={errors ? "%" : "ms"}
        lines={lines}
        cursor={cursor}
        zero={errors}
        precision={errors ? 2 : 0}
        complete={
          covered && lines.every((l) => l.a.length > 0 && l.a.every((v) => v != null))
        }
        peak={Math.max(...lines.flatMap((l) => l.a).filter((v) => v != null))}
        peakLabel={errors ? "Peak" : "Peak average"}
      />
    );
  };
}
