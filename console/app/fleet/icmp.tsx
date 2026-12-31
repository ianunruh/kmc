import { Tooltip } from "@mantine/core";
import { useState } from "react";
import { SampleTime, sampleTime, type ChartCursor } from "~/ui/time-series-chart";
import { windows, type Probe } from "./model";
import { TrendPanel } from "./trend";
import { fmt, Grid, type Scope } from "./ui";

function ErrorRate({ failed, probes }: Pick<Probe, "failed" | "probes">) {
  if (failed == null || !probes) return "—";
  const rate = (100 * failed) / probes;
  return (
    <Tooltip
      label={`${fmt(failed, 0)} failed / ${fmt(probes, 0)} total`}
      events={{ hover: true, focus: true, touch: true }}
      withArrow
    >
      <b tabIndex={0} className={failed ? "fl-probe-rate fl-warn" : "fl-probe-rate"}>
        {rate > 0 && rate < 0.01 ? "<0.01%" : fmt(rate, 2) + "%"}
      </b>
    </Tooltip>
  );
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
      head={[heading, "Latest probe", "Latest RTT", "Error rate"]}
      rows={paths.map((p) => [
        <>
          <b>{p.label}</b>
          <small className="kmc-table-value">{p.instance}</small>
        </>,
        p.success == null ? (
          <span className="fl-muted">No data</span>
        ) : (
          <span className={p.success ? "fl-tag" : "fl-tag fl-critical"}>
            {p.success ? "Success" : "Failed"}
          </span>
        ),
        p.rtt == null ? "—" : fmt(p.rtt, 0) + " ms",
        <ErrorRate key="error-rate" failed={p.failed} probes={p.probes} />,
      ])}
    />
  );
}

type ProbeMetric = "latency" | "errors";
export type ProbeCursor = { index: number; metric: ProbeMetric; time: Date } | null;

export function MapCaption({ cursor }: { cursor: ProbeCursor }) {
  if (!cursor) return <small>Latest RTT</small>;
  return (
    <small>
      {cursor.metric === "errors" ? "Error rate" : "Avg RTT"} ·{" "}
      <SampleTime sample={cursor.time} />
    </small>
  );
}

// All charts inspect the same interval. The active chart selects the map metric.
export function useProbeChart(scope: Scope) {
  const [selection, setSelection] = useState<
    (ChartCursor & { metric: ProbeMetric }) | null
  >(null);
  const { seconds, step } = windows[scope.range];
  const last = seconds / step - 1;
  const index = Math.min(last, selection?.index ?? last);
  const cursor: ProbeCursor = selection && {
    index,
    metric: selection.metric,
    time: sampleTime(scope.end, step, last, index),
  };

  function chart(
    group: (Probe & { name: string })[],
    title: string,
    field: ProbeMetric,
    covered = true,
  ) {
    const errors = field === "errors";
    const lines = group.map((p) => ({ name: p.name, a: p[field] }));
    return (
      <TrendPanel
        scope={scope}
        title={title + (errors ? " error rate" : " latency")}
        unit={errors ? "%" : "ms"}
        lines={lines}
        cursor={[selection, (next) => setSelection(next && { ...next, metric: field })]}
        zero={errors}
        precision={errors ? 2 : 0}
        complete={
          covered && lines.every((l) => l.a.length > 0 && l.a.every((v) => v != null))
        }
        peak={Math.max(...lines.flatMap((l) => l.a).filter((v) => v != null))}
        peakLabel={errors ? "Peak" : "Peak average"}
      />
    );
  }
  return { chart, cursor };
}
