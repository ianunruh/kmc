import {
  IconLayoutDashboard,
  IconCpu,
  IconDatabase,
  IconNetwork,
  IconUsers,
  IconHeartRateMonitor,
} from "@tabler/icons-react";
import {
  useSearchParams,
  useNavigation,
  type ShouldRevalidateFunctionArgs,
} from "react-router";
import type { Route } from "./+types/fleet";
import { pageTitle } from "~/lib/brand";
import { fleet } from "~/fleet/fleet.server";
import { summarize, tabs, type Cluster } from "~/fleet/model";
import { Overview, Health } from "~/fleet/overview";
import { Compute, Storage, Network, Ownership } from "~/fleet/resources";
import { Segment, timestamp, type Scope } from "~/fleet/ui";
import { patchSearchParams } from "~/lib/search-params";
import { tracedLoader } from "~/lib/request-traces.server";
import "~/fleet/fleet.css";

export function meta() {
  return [{ title: pageTitle("Fleet") }];
}
export function headers() {
  return { "Cache-Control": "private, no-store" };
}
export const loader = tracedLoader(async ({ request }: Route.LoaderArgs) =>
  fleet(new URL(request.url).searchParams),
);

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
    ["cluster", "range"].every(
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
  IconUsers,
  IconHeartRateMonitor,
];
const views = { Overview, Compute, Storage, Network, Ownership, Health };

function Coverage({ clusters }: { clusters: Cluster[] }) {
  const missing = clusters.flatMap((c) => {
    const failed = Object.entries(c.sources).filter(
      ([, v]) => v !== "ok" && v !== "absent",
    );
    if (!failed.length) return [];
    const [key, status] = failed.find(([k]) => k === "Prometheus") ?? failed[0];
    return [c.id + " · " + key + " " + status];
  });
  const absent = clusters.flatMap((c) =>
    Object.entries(c.sources)
      .filter(([, v]) => v === "absent")
      .map(([k]) => c.id + " · " + k),
  );
  return (
    <details className="fl-coverage">
      <summary className={missing.length ? "fl-warn" : ""}>
        {missing.length
          ? `Partial data · ${missing.slice(0, 2).join(" · ")}${missing.length > 2 ? " +" + (missing.length - 2) : ""}`
          : "Data sources"}{" "}
        {absent.length > 0 &&
          ` · ${absent.length} optional API${absent.length === 1 ? "" : "s"} absent`}
      </summary>
      {clusters.map((c) => (
        <div key={c.id}>
          <b>{c.id}</b> · Inventory check {timestamp(c.observed)}
          <small>
            {Object.entries(c.sources)
              .filter(([, s]) => s !== "ok")
              .map(([k, v]) => k + " " + v)
              .join(" · ") || "All requested sources returned data."}
          </small>
        </div>
      ))}
      <small>
        Totals cover connected clusters. Cards with partial readings show their scope. A
        dash indicates missing data. Worker traffic covers reporting nodes only.
        Prometheus requires cluster-wide pod visibility and monitoring proxy access.
      </small>
    </details>
  );
}

export default function Fleet({ loaderData }: Route.ComponentProps) {
  const { clusters, ids, scope: cluster, range, end } = loaderData;
  const [params, setParams] = useSearchParams();
  const busy = useNavigation().state !== "idle";
  const tab = tabs.find((t) => t.toLowerCase() === params.get("view")) ?? "Overview";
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
  const scope: Scope = { clusters, stats, range, end, go };
  return (
    <div className="fleet" aria-busy={busy}>
      <header className="fl-title">
        <h2>Fleet overview</h2>
        <div className="fl-inline">
          <small>{busy ? "Updating…" : timestamp(end)}</small>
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
      ) : (
        <div className="fl-panel fl-pad">
          No visible worker inventory. Check cluster reachability and permission to list
          nodes.
        </div>
      )}
    </div>
  );
}
