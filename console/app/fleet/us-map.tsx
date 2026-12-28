import type { Probe } from "./model";
import { backboneSource } from "./model";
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

export function reading(probe: Probe, color: string) {
  if (probe.success == null) return { value: "No data", color: "var(--muted)" };
  if (!probe.success) return { value: "Failed", color: "var(--mantine-color-red-text)" };
  return {
    value: probe.rtt == null ? "Up" : fmt(probe.rtt, 0) + " ms",
    color: `var(--${color})`,
  };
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
