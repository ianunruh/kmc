import { useCallback, useEffect, useState } from "react";
import {
  IconLayoutDashboard,
  IconCpu,
  IconDatabase,
  IconNetwork,
  IconWorld,
  IconRoute,
  IconUsers,
  IconHeartRateMonitor,
} from "@tabler/icons-react";
import {
  useSearchParams,
  useNavigation,
  useFetcher,
  useRouteLoaderData,
  type ShouldRevalidateFunctionArgs,
} from "react-router";
import type { Route } from "./+types/fleet";
import { pageTitle } from "~/lib/brand";
import { fleet } from "~/fleet/fleet.server";
import type { RootLoaderData } from "~/root";
import {
  coverageWarning,
  refreshing,
  summarize,
  tabs,
  type Cluster,
} from "~/fleet/model";
import { Overview, Health } from "~/fleet/overview";
import { Compute, Storage, Network, Ownership } from "~/fleet/resources";
import { WAN } from "~/fleet/wan";
import { Backbone } from "~/fleet/backbone";
import { Segment, type Scope } from "~/fleet/ui";
import { RelativeTime } from "~/ui/relative-time";
import { patchSearchParams } from "~/lib/search-params";
import "~/fleet/fleet.css";

export function meta() {
  return [{ title: pageTitle("Fleet") }];
}
export function headers() {
  return { "Cache-Control": "private, no-store" };
}
export async function loader({ request }: Route.LoaderArgs) {
  return fleet(new URL(request.url).searchParams);
}

export function shouldRevalidate({
  currentUrl,
  nextUrl,
  formMethod,
  defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs) {
  if (
    !formMethod &&
    currentUrl.pathname === nextUrl.pathname &&
    currentUrl.search !== nextUrl.search &&
    ["cluster", "range", "view"].every(
      (k) => currentUrl.searchParams.get(k) === nextUrl.searchParams.get(k),
    )
  )
    return false;
  return defaultShouldRevalidate;
}
const icons = [
  IconLayoutDashboard,
  IconCpu,
  IconDatabase,
  IconNetwork,
  IconWorld,
  IconRoute,
  IconUsers,
  IconHeartRateMonitor,
];
const views = { Overview, Compute, Storage, Network, WAN, Backbone, Ownership, Health };

function SourceDetails({ cluster: c }: { cluster: Cluster }) {
  const totals = Object.values(c.timings).reduce(
    (a, t) => ({
      bytes: a.bytes + (t.bytes ?? 0),
      requests: a.requests + (t.requests ?? 0),
    }),
    { bytes: 0, requests: 0 },
  );
  return (
    <div>
      <b>{c.id}</b>
      {c.pending && " · Loading " + c.pending + "…"}
      {c.observed > 0 && (
        <>
          {" "}
          · Inventory check <RelativeTime value={c.observed * 1000} />
        </>
      )}
      {c.stale && " · Stale"}
      {Object.entries(c.sources)
        .filter(([, s]) => s !== "ok")
        .map(([k, v]) => (
          <small key={k}>
            {k === "ReplicaSets"
              ? "Some pods are grouped by ReplicaSet instead of Deployment (" + v + ")."
              : v === "absent"
                ? (k === "Guests" ? "Cluster API (guest clusters)" : k) + " · Unsupported"
                : k + " · " + v}
          </small>
        ))}
      {totals.requests > 0 && (
        <details className="fl-timings">
          <summary>
            Inventory · {totals.requests} requests · {(totals.bytes / 1e6).toFixed(2)} MB{" "}
            {c.cached?.inventory && " · cached"}
            {c.cached?.metrics && " · metrics cached"}
          </summary>
          <div className="fl-source-grid">
            {Object.entries(c.timings)

              .sort(([, a], [, b]) => b.ms - a.ms)
              .map(([k, t]) => (
                <div className="fl-line" key={k}>
                  <span>{k}</span>
                  <small>
                    {t.cached ? "Cached · " : ""}
                    {t.observed && t.observed !== c.observed ? (
                      <>
                        <RelativeTime value={t.observed * 1000} /> ·{" "}
                      </>
                    ) : null}
                    {t.bytes ? Math.ceil(t.bytes / 1000) + " kB · " : ""}
                    {t.ms} ms
                  </small>
                </div>
              ))}
          </div>
        </details>
      )}
    </div>
  );
}

function Coverage({ clusters }: { clusters: Cluster[] }) {
  const missing = clusters.map(coverageWarning).filter(Boolean);
  const pending = clusters.filter((c) => c.pending).map((c) => c.id);
  return (
    <details className="fl-coverage">
      <summary className={missing.length ? "fl-warn" : ""}>
        {missing.length
          ? `Partial data · ${missing.slice(0, 2).join(" · ")}${missing.length > 2 ? " +" + (missing.length - 2) : ""}`
          : "Data sources"}
        {pending.length > 0 && " · Updating " + pending.join(", ") + "…"}
        {clusters.some((c) => c.stale) && " · Showing previous readings"}
      </summary>
      {clusters.map((c) => (
        <SourceDetails key={c.id} cluster={c} />
      ))}
      <small>
        Totals cover connected clusters. Cards with partial readings show their scope. A
        dash indicates missing data. Uplink traffic covers reporting workers only.
        Prometheus requires cluster-wide pod visibility and monitoring proxy access.
      </small>
    </details>
  );
}

function Update({ url, apply }: { url: string; apply: (c: Cluster) => void }) {
  const { load, data } = useFetcher<typeof import("./api.fleet.$cluster").loader>();
  useEffect(() => {
    void load(url);
  }, [load, url]);
  useEffect(() => {
    if (data) apply(data);
  }, [data, apply]);
  return null;
}

export default function Fleet({ loaderData }: Route.ComponentProps) {
  const { ids, scope: cluster, range, end, revision } = loaderData;
  const root = useRouteLoaderData<RootLoaderData>("root");
  const key = JSON.stringify([
    root?.authMode,
    root?.user?.email,
    root?.user?.teams,
    cluster,
    range,
    loaderData.view,
    end,
  ]);
  const [snapshot, setSnapshot] = useState({
    revision,
    key,
    clusters: loaderData.clusters,
  });
  if (snapshot.revision !== revision || snapshot.key !== key) {
    setSnapshot({
      revision,
      key,
      clusters: loaderData.clusters.map((c, i) =>
        refreshing(c, key === snapshot.key ? snapshot.clusters[i] : undefined, revision),
      ),
    });
  }
  const clusters = snapshot.clusters;
  const stale = clusters.some((c) => c.stale);
  useEffect(() => {
    if (!stale) return;
    const timer = setTimeout(
      () =>
        setSnapshot((current) =>
          current.revision !== revision
            ? current
            : {
                ...current,
                clusters: current.clusters.map((c, i) =>
                  c.stale ? loaderData.clusters[i] : c,
                ),
              },
        ),
      10_000,
    );
    return () => clearTimeout(timer);
  }, [stale, revision, loaderData.clusters]);
  const apply = useCallback(
    (updated: Cluster) => {
      setSnapshot((current) =>
        current.revision !== revision
          ? current
          : {
              ...current,
              clusters: current.clusters.map((c) => (c.id === updated.id ? updated : c)),
            },
      );
    },
    [revision],
  );
  const [params, setParams] = useSearchParams();
  const busy = useNavigation().state !== "idle" || clusters.some((c) => c.pending);
  const tab = loaderData.view;
  const View = views[tab];
  const stats = summarize(clusters);
  const go: Scope["go"] = (target, patch = {}) =>
    setParams(
      patchSearchParams(params, {
        view: target === "Overview" ? null : target.toLowerCase(),
        issue: null,
        metric: null,
        namespace: null,
        ...patch,
      }),
    );
  const scope: Scope = { ids, clusters, stats, range, end, go };
  return (
    <div className="fleet" aria-busy={busy}>
      {clusters
        .filter((c) => c.pending)
        .slice(0, 3)
        .map((c) => (
          <Update
            key={JSON.stringify([revision, c.id, c.pending])}
            url={`/api/fleet/${encodeURIComponent(c.id)}?view=${tab.toLowerCase()}&range=${range}&end=${end}&phase=${c.pending}`}
            apply={apply}
          />
        ))}
      <header className="fl-title">
        <h2>Fleet overview</h2>
        <div className="fl-inline">
          <small>
            {busy ? (
              "Updating…"
            ) : (
              <>
                As of <RelativeTime value={end * 1000} />
              </>
            )}
          </small>
          <select
            aria-label="Cluster scope"
            value={cluster}
            onChange={(e) => go(tab, { cluster: e.target.value })}
          >
            <option value="">All clusters</option>
            {ids.map((id) => (
              <option key={id}>{id}</option>
            ))}
          </select>
          <Segment
            label="Trend window"
            options={["6h", "24h", "7d"] as const}
            selected={range}
            onChange={(r) =>
              setParams(patchSearchParams(params, { range: r }), {
                preventScrollReset: true,
              })
            }
          />
        </div>
      </header>
      <nav className="fl-tabs" aria-label="Fleet views">
        {tabs.map((name, i) => {
          const Icon = icons[i];
          return (
            <button
              key={name}
              aria-current={name === tab ? "page" : undefined}
              onClick={() => go(name)}
            >
              <Icon />
              {name}
              {name === "Health" && stats.problems.length > 0 && (
                <span className="fl-tag fl-warn">{stats.problems.length}</span>
              )}
            </button>
          );
        })}
      </nav>
      <Coverage clusters={clusters} />
      {stats.online.length ? (
        <View key={cluster + tab + (params.get("namespace") ?? "")} scope={scope} />
      ) : busy ? (
        <div className="fl-panel fl-pad" role="status">
          Loading worker inventory…
        </div>
      ) : (
        <div className="fl-panel fl-pad">
          No visible worker inventory. Check cluster reachability and permission to list
          nodes.
        </div>
      )}
    </div>
  );
}
