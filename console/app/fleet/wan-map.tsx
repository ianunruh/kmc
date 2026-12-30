import { IconArrowLeft, IconArrowRight } from "@tabler/icons-react";
import type { ProbeCursor } from "./icmp";
import type { WanPath } from "./model";
import { Panel, type Scope } from "./ui";
import { fremont, MapCaption, position, reading, USOutline } from "./us-map";

const aurora = { id: "homelab", place: "Aurora, CO", x: 356, y: 293, color: "blue" };
const sites = [fremont, aurora];
const midX = (fremont.x + aurora.x) / 2;
const midY = (fremont.y + aurora.y) / 2;
const directions = [
  { from: fremont, to: aurora, offset: -42, Arrow: IconArrowRight },
  { from: aurora, to: fremont, offset: 42, Arrow: IconArrowLeft },
];

export function WanMap({
  scope,
  paths,
  cursor,
}: {
  scope: Scope;
  paths: (WanPath & { source: string })[];
  cursor: ProbeCursor;
}) {
  const links = directions.flatMap((direction) => {
    const { from, to } = direction;
    const probe = paths.find(
      (p) =>
        p.source === from.id &&
        (p.target === to.id || (to === fremont && p.target === "prod")),
    );
    if (!probe) return [];
    return [{ ...direction, ...reading(probe, from.color, cursor) }];
  });
  if (!links.length) return null;
  return (
    <Panel title="US sites" actions={<MapCaption cursor={cursor} />}>
      <div className="fl-map-frame">
        <div className="fl-map">
          <svg
            viewBox="0 0 1000 642.4"
            role="img"
            aria-label="Continental US with Fremont, California and Aurora, Colorado"
          >
            <desc>
              {links
                .map(({ from, to, value }) => `${from.id} to ${to.id} ${value}`)
                .join(". ")}
            </desc>
            <USOutline />
            {links.map(({ from, to, up, offset, color }) => (
              <path
                key={from.id}
                d={`M${from.x} ${from.y} Q${midX} ${midY + 2 * offset} ${to.x} ${to.y}`}
                fill="none"
                stroke={color}
                strokeWidth="2"
                strokeDasharray={up ? undefined : "4 3"}
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </svg>
          {links.map(({ from, to, value, color, Arrow, offset }) => (
            <span
              key={from.id}
              className="fl-map-rtt"
              style={{ ...position(midX, midY + offset), color }}
              title={`${from.id} → ${to.id}`}
              aria-hidden
            >
              <Arrow />
              {value}
            </span>
          ))}
          {sites.map((site) => {
            const active =
              scope.clusters.length === 1 && scope.clusters[0].id === site.id;
            const enabled = scope.ids.length > 1 && scope.ids.includes(site.id);
            return (
              <button
                key={site.id}
                className="fl-map-site"
                style={{ ...position(site.x, site.y), color: `var(--${site.color})` }}
                disabled={!enabled}
                aria-pressed={enabled ? active : undefined}
                title={
                  enabled
                    ? active
                      ? "Show all clusters"
                      : "Show probes from " + site.id
                    : undefined
                }
                onClick={() => scope.go("WAN", { cluster: active ? null : site.id })}
              >
                <span>
                  <b>{site.id}</b>
                  <small>{site.place}</small>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </Panel>
  );
}
