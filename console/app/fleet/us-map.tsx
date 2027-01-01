import type { ProbeCursor } from "./icmp";
import type { Probe } from "./model";
import { fmt } from "./ui";

export function position(x: number, y: number) {
  return { left: x / 10 + "%", top: (y / 642.4) * 100 + "%" };
}

const missing = { up: false, value: "No data", color: "var(--muted)" };
const failed = { up: false, value: "Failed", color: "var(--mantine-color-red-text)" };

export function latestReading(
  probe: Pick<Probe, "success" | "rtt"> | undefined,
  color: string,
  digits = 0,
) {
  if (probe?.success == null) return missing;
  if (!probe.success) return failed;
  return {
    up: true,
    color: `var(--${color})`,
    value: probe.rtt == null ? "Up" : fmt(probe.rtt, digits) + " ms",
  };
}

export function reading(probe: Probe, color: string, cursor: ProbeCursor) {
  if (!cursor) return latestReading(probe, color);
  const up = { up: true, color: `var(--${color})` };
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
      fill="var(--kmc-map-land)"
      stroke="var(--kmc-control-border)"
    />
  );
}
