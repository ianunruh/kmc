import { backboneSource } from "./model";

export type NetworkView = "backbone" | "wan";

// Skydeck's Albers projection, in the viewBox of continental-us.svg.
export const fremont = {
  id: backboneSource,
  city: "Fremont",
  place: "Fremont, CA",
  x: 50,
  y: 284,
  color: "mint",
};
const aurora = {
  id: "homelab",
  city: "Aurora",
  place: "Aurora, CO",
  x: 356,
  y: 293,
  color: "blue",
};
export const wanSites = [fremont, aurora];
export const directions = [
  { from: fremont, to: aurora, offset: -42 },
  { from: aurora, to: fremont, offset: 42 },
];

// Fremont and SJC2 share a pin at this scale.
export const backboneSites = [
  {
    pop: "SJC2",
    city: "San Jose",
    x: fremont.x,
    y: fremont.y,
    bend: 0,
    side: "below",
    color: "mint",
  },
  {
    pop: "DEN1",
    city: "Denver",
    x: 354,
    y: 289,
    bend: -150,
    side: "above",
    color: "blue",
  },
  {
    pop: "MCI3",
    city: "Kansas City",
    x: 535,
    y: 311,
    bend: 140,
    side: "right",
    color: "violet",
  },
];

type Point = { x: number; y: number };
export function arc(from: Point, to: Point, bend: number) {
  return `M${from.x} ${from.y} Q${(from.x + to.x) / 2} ${(from.y + to.y) / 2 + bend} ${to.x} ${to.y}`;
}
