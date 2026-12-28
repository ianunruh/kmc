import { useState } from "react";
import type { WanPath } from "./model";
import { TrendPanel } from "./trend";
import { fmt, Grid, Panel, type Scope } from "./ui";
import { WanMap } from "./wan-map";

function errorRate({ failed, probes }: WanPath) {
  if (failed == null || !probes) return "—";
  const rate = (100 * failed) / probes;
  return rate > 0 && rate < 0.01 ? "<0.01%" : fmt(rate, 2) + "%";
}

export function WAN({ scope }: { scope: Scope }) {
  const cursor = useState<number | null>(null);
  const paths = scope.clusters.flatMap((c) =>
    (c.wan ?? []).map((p) => ({ ...p, source: c.id })),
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
  function chart(group: typeof paths, title: string, metric: "latency" | "errors") {
    const errors = metric === "errors";
    const sources = new Set(group.map((p) => p.source));
    const lines = group.map((p) => ({
      name: p.path === "wan" ? p.source : p.source + " → " + p.target,
      a: p[metric],
    }));
    return (
      <TrendPanel
        scope={scope}
        title={title + (errors ? " error rate" : " latency")}
        unit={errors ? "%" : "ms"}
        lines={lines}
        cursor={cursor}
        zero={errors}
        precision={2}
        complete={
          sources.size === scope.clusters.length &&
          lines.every((l) => l.a.length > 0 && l.a.every((v) => v != null))
        }
        peak={Math.max(...lines.flatMap((l) => l.a).filter((v) => v != null))}
        peakLabel={errors ? "Peak" : "Peak average"}
      />
    );
  }

  return (
    <>
      <div className="fl-wan-summary">
        <Panel
          title="ICMP paths"
          actions={<small>Blackbox Exporter · {scope.range}</small>}
          footer="Latency charts average successful replies. Error rates count failed probes out of all recorded probes."
        >
          <Grid
            head={["Path", "Latest probe", "Latest RTT", "Failed / total", "Error rate"]}
            rows={[...cloudflare, ...remote].map((p) => [
              <>
                <b>
                  {p.source} → {p.target}
                </b>
                <small>{p.instance}</small>
              </>,
              p.success == null ? (
                <span className="fl-muted">No data</span>
              ) : (
                <span className={p.success ? "fl-tag" : "fl-tag fl-critical"}>
                  {p.success ? "Success" : "Failed"}
                </span>
              ),
              p.rtt == null ? "—" : fmt(p.rtt, 2) + " ms",
              p.failed == null ? "—" : fmt(p.failed, 0) + " / " + fmt(p.probes, 0),
              <b key="error-rate" className={p.failed ? "fl-warn" : undefined}>
                {errorRate(p)}
              </b>,
            ])}
          />
        </Panel>
        <WanMap scope={scope} paths={remote} />
      </div>
      <div className="fl-wan">
        {chart(cloudflare, "Cloudflare", "latency")}
        {chart(remote, "Site-to-site", "latency")}
        {chart(cloudflare, "Cloudflare", "errors")}
        {chart(remote, "Site-to-site", "errors")}
      </div>
    </>
  );
}
