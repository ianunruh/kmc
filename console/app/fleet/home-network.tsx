import { ScopedLink as Link } from "~/shell/scope";
import { Group, SegmentedControl } from "@mantine/core";
import { IconActivityHeartbeat, IconArrowRight } from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { useFetcher } from "react-router";
import type { loader } from "~/routes/api.network-map";
import { arc, backboneSites, directions, fremont, type NetworkView } from "./map-sites";
import { latestReading, position, USOutline } from "./us-map";

const backbone = backboneSites.map((site) => ({
  ...site,
  id: site.pop,
  label: site.city,
  path: site.bend ? arc(fremont, site, site.bend) : null,
  arrow: null,
}));
const wan = directions.map(({ from, to, offset }) => ({
  ...from,
  label: `${from.city} → ${to.city}`,
  side: from === fremont ? "below" : "right",
  path: arc(from, to, 4 * offset),
  arrow: `translate(${(from.x + to.x) / 2} ${(from.y + to.y) / 2 + 2 * offset}) rotate(${from === fremont ? 0 : 180})`,
}));

export function HomeNetwork() {
  const [view, setView] = useState<NetworkView>("backbone");
  const { data, load } = useFetcher<typeof loader>();
  useEffect(() => {
    void load("/api/network-map?view=" + view);
  }, [load, view]);

  const readings = data?.view === view ? data.readings : undefined;
  const sites = (view === "backbone" ? backbone : wan).map((site) => {
    const probe = readings?.find((p) => p.id === site.id);
    return { ...site, ...latestReading(probe, site.color, 1) };
  });
  return (
    <section className="home-network kmc-panel" aria-labelledby="network-latency">
      <Group component="header" justify="space-between" gap="xs">
        <h2 className="kmc-section-title" id="network-latency">
          <IconActivityHeartbeat size={21} aria-hidden />
          Network latency
        </h2>
        <SegmentedControl<NetworkView>
          aria-label="Network view"
          value={view}
          onChange={setView}
          data={[
            { value: "backbone", label: "Backbone" },
            { value: "wan", label: "WAN" },
          ]}
        />
      </Group>
      <div className="home-network-body">
        <div className="home-map" aria-hidden>
          <svg viewBox="0 0 1000 642.4">
            <USOutline />
            {sites.map(
              ({ id, path, arrow, up, color }) =>
                path && (
                  <g key={id} color={color}>
                    <path
                      d={path}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeDasharray={up ? undefined : "4 4"}
                      vectorEffect="non-scaling-stroke"
                    />
                    {arrow && (
                      <path
                        transform={arrow}
                        fill="currentColor"
                        d="M-15 -13 17 0-15 13Z"
                      />
                    )}
                  </g>
                ),
            )}
            {sites.map(({ id, x, y, color }) => (
              <g key={id} fill={color}>
                <circle cx={x} cy={y} r="27" opacity="0.16" />
                <circle
                  cx={x}
                  cy={y}
                  r="13"
                  stroke="var(--kmc-panel)"
                  strokeWidth="1.5"
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            ))}
          </svg>
          {sites.map(({ id, city, x, y, side }) => (
            <span key={id} style={position(x, y)} data-side={side}>
              {city}
            </span>
          ))}
        </div>
        <div className="home-readings">
          <h3>{view === "backbone" ? "Hurricane Electric" : "Site to site"}</h3>
          <small>
            {view === "backbone"
              ? "Round trip from " + fremont.id
              : "Round trip from each cluster"}
          </small>
          <dl aria-live="polite" aria-busy={!readings}>
            {sites.map(({ id, label, color, value, up }) => (
              <div key={id}>
                <dt>
                  <span style={{ background: color }} />
                  {label}
                </dt>
                <dd style={{ color: up ? undefined : color }}>
                  {readings ? value : "…"}
                </dd>
              </div>
            ))}
          </dl>
          <Link to={"/fleet?view=" + view}>
            View in Fleet <IconArrowRight size={16} aria-hidden />
          </Link>
        </div>
      </div>
    </section>
  );
}
