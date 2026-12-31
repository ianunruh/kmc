import { MapCaption, ProbeTable, useProbeChart, type ProbeCursor } from "./icmp";
import { backboneSource, type BackbonePath } from "./model";
import { seriesColor } from "./trend";
import { Panel, type Scope } from "./ui";
import { position, reading, USOutline } from "./us-map";
import { arc, backboneSites as sites, fremont } from "./map-sites";

function displayPaths(paths: BackbonePath[], cursor: ProbeCursor) {
  return paths
    .map((p) => {
      const site = sites.find((s) => s.pop === p.pop);
      const name = p.provider + " " + p.pop;
      const label =
        p.provider === "HE"
          ? name + (site ? " · " + site.city : "")
          : p.provider + " handoff · " + p.pop;
      return { ...p, site, name, label };
    })
    .sort(
      (a, b) =>
        (a.site?.x ?? Infinity) - (b.site?.x ?? Infinity) ||
        a.pop.localeCompare(b.pop) ||
        Number(b.provider === "HE") - Number(a.provider === "HE") ||
        a.provider.localeCompare(b.provider),
    )
    .map((p, i) => ({ ...p, ...reading(p, seriesColor(i), cursor) }));
}

function BackboneMap({
  paths,
  cursor,
}: {
  paths: ReturnType<typeof displayPaths>;
  cursor: ProbeCursor;
}) {
  const groups = sites.flatMap((site) => {
    const rows = paths.filter((p) => p.site === site);
    return rows.length ? [{ ...site, rows }] : [];
  });
  if (!groups.length) return null;
  return (
    <Panel title="US backbone" actions={<MapCaption cursor={cursor} />}>
      <div className="fl-map-frame">
        <div className="fl-map">
          <svg
            viewBox="0 0 1000 642.4"
            role="img"
            aria-label={"ICMP from " + backboneSource}
          >
            <desc>
              {groups
                .flatMap(({ rows }) => rows.map((p) => p.label + " " + p.value))
                .join(". ")}
            </desc>
            <USOutline />
            {groups
              .filter((site) => site.pop !== "SJC2")
              .map(({ pop, x, y, bend, rows }) => (
                <path
                  key={pop}
                  d={arc(fremont, { x, y }, bend)}
                  fill="none"
                  stroke={rows[0].color}
                  strokeDasharray={rows[0].up ? undefined : "4 3"}
                  strokeWidth="2"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
            {groups.map(({ pop, x, y, rows }) => (
              <circle
                key={pop}
                cx={x}
                cy={y}
                r="12"
                fill={rows[0].color}
                stroke="var(--paper)"
                strokeWidth="2"
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </svg>
          {groups.map(({ pop, x, y, rows, side }) => (
            <div
              key={pop}
              className={"fl-pop fl-pop-" + side}
              style={position(x, y)}
              aria-hidden
            >
              {rows.map((p) => (
                <div key={p.instance} title={p.label + " · " + p.instance}>
                  <i style={{ background: p.color }} />
                  {p.provider === "HE" ? pop : p.provider}
                  <b style={{ color: p.color }}>{p.value}</b>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </Panel>
  );
}

export function Backbone({ scope }: { scope: Scope }) {
  const { chart, cursor } = useProbeChart(scope);
  const source = scope.clusters.find((c) => c.id === backboneSource);
  if (!source) {
    return (
      <div className="fl-panel fl-pad fl-inline" role="status">
        Backbone probes run from {backboneSource}.
        {scope.ids.includes(backboneSource) && (
          <button
            className="fl-link"
            onClick={() => scope.go("Backbone", { cluster: backboneSource })}
          >
            Show {backboneSource}
          </button>
        )}
      </div>
    );
  }
  if (!source.backbone?.length) {
    return (
      <div className="fl-panel fl-pad" role="status">
        {source.pending
          ? "Loading backbone probes…"
          : `No backbone probes found for ${backboneSource}. Check Prometheus access and Blackbox Exporter targets.`}
      </div>
    );
  }
  const paths = displayPaths(source.backbone, cursor);
  return (
    <>
      <div className="fl-wan-summary">
        <Panel
          title="Hurricane Electric"
          actions={
            <small>
              ICMP from {backboneSource} · {scope.range}
            </small>
          }
          footer="Each probe measures one router interface. Routers can rate-limit ICMP replies even when traffic is flowing."
        >
          <ProbeTable heading="Destination" paths={paths} />
        </Panel>
        <BackboneMap paths={paths} cursor={cursor} />
      </div>
      <div className="fl-wan">
        {chart(paths, "Backbone", "latency")}
        {chart(paths, "Backbone", "errors")}
      </div>
    </>
  );
}
