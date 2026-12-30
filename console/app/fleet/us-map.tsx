import type { ProbeCursor } from "./icmp";
import { backboneSource, type Probe } from "./model";
import { SampleTime } from "~/ui/time-series-chart";
import { fmt } from "./ui";

// Skydeck's Albers projection, in the viewBox of continental-us.svg.
export const fremont = {
  id: backboneSource,
  place: "Fremont, CA",
  x: 50,
  y: 284,
  color: "mint",
};

export function position(x: number, y: number) {
  return { left: x / 10 + "%", top: (y / 642.4) * 100 + "%" };
}

export function MapCaption({ cursor }: { cursor: ProbeCursor }) {
  if (!cursor) return <small>Latest RTT</small>;
  return (
    <small>
      {cursor.metric === "errors" ? "Error rate" : "Avg RTT"} ·{" "}
      <SampleTime sample={cursor.time} />
    </small>
  );
}

const missing = { up: false, value: "No data", color: "var(--muted)" };
const failed = { up: false, value: "Failed", color: "var(--mantine-color-red-text)" };

export function reading(probe: Probe, color: string, cursor: ProbeCursor) {
  const up = { up: true, color: `var(--${color})` };
  if (!cursor) {
    if (probe.success == null) return missing;
    if (!probe.success) return failed;
    return { ...up, value: probe.rtt == null ? "Up" : fmt(probe.rtt, 0) + " ms" };
  }

  const loss = probe.errors[cursor.index];
  if (cursor.metric === "errors") {
    if (loss == null) return missing;
    return { ...(loss === 100 ? failed : up), value: fmt(loss, 2) + "%" };
  }
  const latency = probe.latency[cursor.index];
  if (latency == null) return loss === 100 ? failed : missing;
  return { ...up, value: fmt(latency, 0) + " ms" };
}

export function USOutline() {
  return (
    <use
      href="/continental-us.svg#land"
      fill="var(--sub)"
      stroke="var(--kmc-control-border)"
    />
  );
}
