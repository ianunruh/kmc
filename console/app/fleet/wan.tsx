import { ProbeTable, useProbeChart } from "./icmp";
import { Panel, type Scope } from "./ui";
import { WanMap } from "./wan-map";

export function WAN({ scope }: { scope: Scope }) {
  const { chart, cursor } = useProbeChart(scope);
  const paths = scope.clusters.flatMap((c) =>
    (c.wan ?? []).map((p) => {
      const label = c.id + " → " + p.target;
      return { ...p, source: c.id, label, name: p.path === "wan" ? c.id : label };
    }),
  );
  if (!paths.length) {
    return (
      <div className="fl-panel fl-pad" role="status">
        {scope.clusters.some((c) => c.pending)
          ? "Loading ICMP probes…"
          : "No Cloudflare or site-to-site ICMP probes found. Check Prometheus access and blackbox-exporter targets."}
      </div>
    );
  }

  const cloudflare = paths.filter((p) => p.path === "wan");
  const remote = paths.filter((p) => p.path === "remote");
  const covered = (group: typeof paths) =>
    new Set(group.map((p) => p.source)).size === scope.clusters.length;
  return (
    <>
      <div className="fl-wan-summary">
        <Panel
          title="ICMP paths"
          actions={<small>Blackbox Exporter · {scope.range}</small>}
          footer="Latency charts average successful replies. Error rates count failed probes out of all recorded probes."
        >
          <ProbeTable heading="Path" paths={[...cloudflare, ...remote]} />
        </Panel>
        <WanMap scope={scope} paths={remote} cursor={cursor} />
      </div>
      <div className="fl-wan">
        {chart(cloudflare, "Cloudflare", "latency", covered(cloudflare))}
        {chart(remote, "Site-to-site", "latency", covered(remote))}
        {chart(cloudflare, "Cloudflare", "errors", covered(cloudflare))}
        {chart(remote, "Site-to-site", "errors", covered(remote))}
      </div>
    </>
  );
}
