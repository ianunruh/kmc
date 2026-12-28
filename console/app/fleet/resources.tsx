import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ALL_CLUSTERS, withSearch } from "~/lib/search-params";
import {
  fmt,
  percent,
  pair,
  count,
  Gauge,
  Grid,
  Panel,
  Stats,
  Segment,
  type Scope,
} from "./ui";
import {
  ratio,
  reportingScope,
  slots,
  sum,
  vmPath,
  type Claim,
  type Cluster,
  type Namespace,
} from "./model";
import { Usage } from "./overview";
import { Trend } from "./trend";

export function Compute({ scope }: { scope: Scope }) {
  const { stats: s } = scope;
  const [params] = useSearchParams();
  const [cores, setCores] = useState(4);
  const [pool, setPool] = useState<"KVM" | "All workers">("KVM");
  const [selected, setSelected] = useState("");
  const nodes = s.online
    .flatMap((c) => c.workers.map((n) => ({ n, c })))
    .filter(({ n }) => pool === "All workers" || n.kvm);
  const ram = cores * 4;
  const active = nodes.find(({ c, n }) => c.id + "/" + n.name === selected);
  const available = nodes.filter(
    ({ n, c }) => c.sources.Pods === "ok" && slots(n, cores, ram) > 0,
  );
  const complete = nodes.every(({ c }) => c.sources.Pods === "ok");
  return (
    <>
      <Stats
        items={[
          [
            "Worker CPU",
            fmt(s.reading("cpu")) + " cores",
            fmt(s.cpuReq) + " / " + s.cpu + " requested",
          ],
          [
            "Worker RAM",
            fmt(s.reading("ram"), 0) + " GiB",
            fmt(s.ramReq, 0) + " / " + fmt(s.ram, 0) + " GiB requested",
          ],
          [
            "KVM hosts",
            pair(s.workers.filter((n) => n.kvm).length, s.workers.length),
            "Workers advertising KVM",
          ],
          [
            "VM inventory",
            pair(s.count("VMs", "on"), s.count("VMs", "vms")),
            (s.count("VMs", "off") ?? "—") + " off by policy",
          ],
        ]}
      />
      <div className="fl-split">
        <Usage scope={scope} initial={params.get("metric") === "ram" ? "ram" : "cpu"} />
        <Panel
          title="Placement estimate"
          actions={<span className="fl-tag fl-review">What if</span>}
        >
          <div className="fl-pad fl-form">
            <div className="fl-line">
              Host pool
              <Segment
                options={["KVM", "All workers"] as const}
                label="Host pool"
                selected={pool}
                onChange={setPool}
              />
            </div>
            <label className="fl-line">
              New request
              <select value={cores} onChange={(e) => setCores(Number(e.target.value))}>
                {[2, 4, 8, 16].map((n) => (
                  <option key={n} value={n}>
                    {n} CPU · {n * 4} GiB
                  </option>
                ))}
              </select>
            </label>
            <div className="fl-callout" aria-live="polite">
              <div className="fl-line">
                <b>
                  {available.length} of {nodes.length} hosts fit
                </b>
                <span className="fl-tag">
                  {complete
                    ? sum(available, ({ n }) => slots(n, cores, ram)) + " slots max"
                    : "Partial"}
                </span>
              </div>
              <small>
                {available
                  .slice(0, 3)
                  .map(({ n, c }) => c.id + "/" + n.name)
                  .join(" · ") || "No confirmed fit"}
                {available.length > 3 ? " +" + (available.length - 3) : ""}
              </small>
            </div>
            <small>
              Uses unrequested CPU and RAM on Ready, uncordoned nodes. VM overhead, init
              containers, affinity, quotas, storage and taints can reduce fit.
            </small>
          </div>
        </Panel>
      </div>
      <Panel
        title={pool === "KVM" ? "KVM hosts" : "All workers"}
        actions={
          <button className="fl-link" onClick={() => scope.go("Ownership")}>
            By namespace ↗
          </button>
        }
        footer="Free capacity is allocatable less active container requests. VM use is already included in worker usage."
      >
        {active && (
          <div className="fl-sub">
            <div className="fl-line">
              <b>{selected}</b>
              <button className="fl-link" onClick={() => setSelected("")}>
                Close
              </button>
            </div>
            <span>
              Worker containers · {fmt(active.n.cpuUsed ?? null, 2)} cores ·{" "}
              {fmt(active.n.ramUsed ?? null)} GiB working set
            </span>
            {active.n.largestRequest && (
              <div className="fl-line">
                Largest CPU request · {fmt(active.n.largestRequest.cores, 2)} cores
                <button
                  className="fl-link"
                  onClick={() =>
                    scope.go("Ownership", {
                      cluster: active.c.id,
                      namespace: active.n.largestRequest!.namespace,
                    })
                  }
                >
                  {active.n.largestRequest.namespace} ↗
                </button>
              </div>
            )}
          </div>
        )}
        <Grid
          head={["Worker", "CPU req.", "RAM req.", "Free CPU", "Free GiB", "Fits"]}
          rows={nodes
            .sort((a, b) => b.n.cpuReq / b.n.cpu - a.n.cpuReq / a.n.cpu)
            .map(({ n, c }) => {
              const valid = c.sources.Pods === "ok";
              const cpu = valid ? ratio(n.cpuReq, n.cpu) : null;
              return [
                <>
                  <button
                    className="fl-link"
                    onClick={() => setSelected(c.id + "/" + n.name)}
                  >
                    {n.name} ›
                  </button>
                  <small>
                    {c.id} · {n.arch}
                    {!n.ready ? " · Not Ready" : n.cordoned ? " · cordoned" : ""}
                  </small>
                </>,
                <Gauge
                  key="cpu"
                  value={cpu}
                  color={cpu != null && cpu >= 0.9 ? "amber" : "mint"}
                />,
                <Gauge
                  key="ram"
                  value={valid ? ratio(n.ramReq, n.ram) : null}
                  color="blue"
                />,
                valid ? fmt(n.cpu - n.cpuReq, 2) : null,
                valid ? fmt(n.ram - n.ramReq) : null,
                valid ? slots(n, cores, ram) : null,
              ];
            })}
        />
      </Panel>
      <Panel
        title="Virtualization"
        actions={
          <Link
            className="fl-link"
            to={withSearch("/vms", { cluster: params.get("cluster") || ALL_CLUSTERS })}
          >
            Virtual machines ↗
          </Link>
        }
      >
        <Grid
          head={["Cluster", "VMs running", "Off by policy", "Guest clusters", "Paused"]}
          rows={s.online.map((c) => [
            c.id,
            pair(count(c, "VMs", "on"), count(c, "VMs", "vms")),
            count(c, "VMs", "off"),
            c.sources.Guests === "absent" ? "API absent" : count(c, "Guests", "guests"),
            count(c, "Guests", "paused"),
          ])}
        />
      </Panel>
    </>
  );
}

function usage(p: Claim) {
  return p.used != null && p.capacity ? ratio(p.used, p.capacity) : null;
}
function classes(c: Cluster) {
  const groups = new Map<string, Claim[]>();
  for (const p of c.claims) {
    const rows = groups.get(p.storage) ?? [];
    rows.push(p);
    groups.set(p.storage, rows);
  }
  return Array.from(groups, ([key, items]) => {
    const measured = items.filter((p) => usage(p) != null);
    const max = measured.length ? Math.max(...measured.map((p) => usage(p)!)) : null;
    return [
      <>
        {key}
        <small>{c.id}</small>
      </>,
      items.length,
      measured.length,
      fmt(
        sum(items, (p) => p.requested),
        0,
      ),
      key.startsWith("local-rook") ? (
        "Backing PVC"
      ) : (
        <Gauge value={max} color={(max ?? 0) >= 0.9 ? "amber" : "blue"} />
      ),
    ];
  });
}
export function Storage({ scope }: { scope: Scope }) {
  const { stats: s } = scope;
  const [params] = useSearchParams();
  const [lens, setLens] = useState<"Raw" | "PVC">(
    params.get("metric") === "volume" ? "PVC" : "Raw",
  );
  const volumes = s.online
    .flatMap((c) => c.claims.map((p) => ({ c, p, ratio: usage(p) })))
    .filter((v) => v.ratio != null)
    .sort((a, b) => b.ratio! - a.ratio!);
  return (
    <>
      <Stats
        items={[
          [
            "Ceph raw",
            percent(ratio(s.raw, s.capacity)),
            fmt(s.raw) + " / " + fmt(s.capacity) + " TiB",
          ],
          [
            "PVCs bound",
            pair(s.count("PVCs", "bound"), s.count("PVCs", "claims")),
            volumes.length + " reporting filesystem stats",
          ],
          [
            "Data volumes",
            pair(s.count("Volumes", "imported"), s.count("Volumes", "volumes")),
            "Succeeded / total",
          ],
          [
            "Bucket claims",
            pair(s.count("Buckets", "boundBuckets"), s.count("Buckets", "buckets")),
            "Bound / total",
          ],
        ]}
      />
      <div className="fl-split">
        <Trend
          scope={scope}
          metric={lens === "Raw" ? "raw" : "volume"}
          actions={
            <Segment
              options={["Raw", "PVC"] as const}
              selected={lens}
              label="Storage trend"
              onChange={setLens}
            />
          }
        />
        <Panel
          title="Fullest filesystem per cluster"
          footer="PVC history tracks the claim with the highest current utilization."
        >
          {s.online.map((c) => {
            const v = volumes.find((row) => row.c.id === c.id);
            return (
              <div className="fl-sub" key={c.id}>
                <div className="fl-line">
                  <b>{c.id}</b>
                  {v && (
                    <span>
                      {fmt(v.p.used!)} / {fmt(v.p.capacity!)} GiB
                    </span>
                  )}
                </div>
                <small>{c.volume ?? "No filesystem samples"}</small>
                {v && (
                  <Gauge value={v.ratio} color={v.ratio! >= 0.9 ? "amber" : "mint"} />
                )}
              </div>
            );
          })}
        </Panel>
      </div>
      <Panel
        title="Ceph by device class"
        footer="Raw bytes include replication. Pool placement and recovery reserves limit usable capacity."
      >
        <Grid
          head={["Class", "Health", "Used", "Total TiB", "Used TiB", "Free TiB"]}
          rows={s.online.flatMap((c) =>
            c.ceph.map((r) => [
              <>
                {r.name.toUpperCase()}
                <small>{c.id}</small>
              </>,
              ["OK", "Warning", "Error"][c.counts.cephHealth] ?? "—",
              <Gauge key="usage" value={ratio(r.used, r.capacity)} color="violet" />,
              fmt(r.capacity, 2),
              fmt(r.used, 2),
              fmt(r.capacity - r.used, 2),
            ]),
          )}
        />
      </Panel>
      <Panel
        title="Volume coverage"
        footer="Logical claims can share storage. Rook backing claims are kept separate from physical use."
      >
        <Grid
          head={["Storage class", "PVCs", "Reporting", "Requested GiB", "Highest use"]}
          rows={s.online.flatMap(classes)}
        />
      </Panel>
    </>
  );
}

export function Network({ scope }: { scope: Scope }) {
  const { stats: s } = scope;
  const traffic = reportingScope(s, "rx");
  const missing = s.workers.length - s.reporting;
  const bonds = s.workers.flatMap((n) => n.bonds),
    bad = bonds.filter((b) => b.active < b.total);
  return (
    <>
      <Stats
        items={[
          [
            "Inbound",
            fmt(traffic.reading("rx"), 0) + " Mb/s",
            pair(s.reporting, s.workers.length) + " workers reporting",
          ],
          ["Outbound", fmt(traffic.reading("tx"), 0) + " Mb/s", "Worker uplinks · 5m"],
          [
            "Load balancers",
            pair(s.count("Services", "assigned"), s.count("Services", "lb")),
            "External address assigned",
          ],
          [
            "HTTP routes",
            pair(s.count("HTTPRoutes", "accepted"), s.count("HTTPRoutes", "routes")),
            "Accepted by a parent",
          ],
        ]}
      />
      <div className="fl-split">
        <Trend scope={scope} metric="rx" />
        <Panel
          title="Link health"
          actions={
            <button className="fl-link" onClick={() => scope.go("Health")}>
              Review ↗
            </button>
          }
          footer="Rates include internal traffic. Each worker contributes bond0 or, if unavailable, ens18."
        >
          <div className="fl-pad fl-form">
            <div className="fl-line">
              Intact bonds{" "}
              <b>{bonds.length ? pair(bonds.length - bad.length, bonds.length) : "—"}</b>
            </div>
            {s.online.flatMap((c) =>
              c.workers.flatMap((n) =>
                n.bonds
                  .filter((b) => b.active < b.total)
                  .map((b) => (
                    <div key={c.id + n.name + b.name} className="fl-callout fl-warn">
                      {c.id} / {n.name} · {b.name}
                      <small>
                        {b.active}/{b.total} members active
                      </small>
                    </div>
                  )),
              ),
            )}
            <small>
              {missing} worker{missing === 1 ? "" : "s"} missing uplink samples.
            </small>
          </div>
        </Panel>
      </div>
      <Panel
        title="Private networking"
        actions={
          <Link
            to={withSearch("/topology", {
              cluster: s.online.length === 1 ? s.online[0].id : null,
            })}
            className="fl-link"
          >
            Network map ↗
          </Link>
        }
        footer={`${s.count("Attachments", "Attachments") ?? "—"} attachments · ${s.count("Floating", "Floating") ?? "—"} floating IPs · ${s.count("Forwards", "Forwards") ?? "—"} port forwards`}
      >
        <Grid
          head={[
            "Cluster",
            "VPCs ready",
            "Routers ready",
            "Transit",
            "Bound IPs",
            "VLANs used",
          ]}
          rows={s.online.map((c) => [
            c.id,
            pair(count(c, "VPCs", "readyVPCs"), count(c, "VPCs", "VPCs")),
            pair(count(c, "Routers", "readyRouters"), count(c, "Routers", "routers")),
            count(c, "Transit", "Transit"),
            count(c, "Addresses", "readyAddresses"),
            c.sources.VLANs !== "ok"
              ? "—"
              : c.counts.allocated || c.counts.available
                ? pair(c.counts.allocated, c.counts.allocated + c.counts.available)
                : "No pool",
          ])}
        />
      </Panel>
      <Panel title="Worker uplinks">
        <Grid
          head={["Worker", "Bond members", "In · Mb/s", "Out · Mb/s", "Coverage"]}
          rows={s.online.flatMap((c) =>
            c.workers.map((n) => [
              <>
                {n.name}
                <small>{c.id}</small>
              </>,
              n.bonds.map((b) => b.name + " " + b.active + "/" + b.total).join(", ") ||
                "—",
              fmt(n.rx ?? null),
              fmt(n.tx ?? null),
              n.rx != null && n.tx != null ? "Reporting" : "Missing",
            ]),
          )}
        />
      </Panel>
    </>
  );
}

const orders = {
  cpuReq: "CPU requested",
  cpuUsed: "CPU used",
  ramReq: "RAM requested",
  ramUsed: "RAM used",
  blockGiB: "Block storage",
  pods: "Pods",
};
type Sort = keyof typeof orders;
function matches(c: Cluster, ns: Namespace, query: string) {
  return [c.id, ns.name, ns.owner || "Unassigned"]
    .join(" ")
    .toLowerCase()
    .includes(query.trim().toLowerCase());
}
export function Ownership({ scope }: { scope: Scope }) {
  const { stats: s } = scope;
  const [params] = useSearchParams();
  const [q, setQ] = useState(params.get("namespace") ?? "");
  const [sort, setSort] = useState<Sort>("cpuReq");
  const [limit, setLimit] = useState(12);
  const vms = s.online.flatMap((c) => c.vms.map((v) => ({ c, v })));
  const rows = s.online
    .flatMap((c) => c.namespaces.map((ns) => ({ ns, c })))
    .filter(({ ns, c }) => matches(c, ns, q))
    .sort(
      (a, b) =>
        (b.ns[sort] ?? -1) - (a.ns[sort] ?? -1) || a.ns.name.localeCompare(b.ns.name),
    );
  const tagged = vms.filter(({ v }) => v.owner).length;
  const scopedVMs = vms.filter(({ c, v }) =>
    [c.id, v.namespace, v.name, v.owner || "Unassigned"]
      .join(" ")
      .toLowerCase()
      .includes(q.trim().toLowerCase()),
  );
  return (
    <>
      <Stats
        items={[
          ["VM owners", pair(tagged, s.count("VMs", "vms")), "Explicit KMC annotation"],
          [
            "VMs unassigned",
            s.count("VMs", "vms") != null ? vms.length - tagged : "—",
            "No explicit owner",
          ],
          ["CPU requested", fmt(s.cpuReq, 2), "Worker cores"],
          ["RAM requested", fmt(s.ramReq, 0), "GiB on workers"],
        ]}
      />
      <Panel
        title="Namespaces"
        actions={
          <div className="fl-inline">
            <input
              type="search"
              value={q}
              placeholder="Namespace or owner"
              aria-label="Filter namespace or owner"
              onChange={(e) => {
                setQ(e.target.value);
                setLimit(12);
              }}
            />
            <select
              aria-label="Rank by"
              value={sort}
              onChange={(e) => setSort(e.target.value as Sort)}
            >
              {Object.entries(orders).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
        }
        footer={
          <>
            <span>Worker use and requests · Ceph block claims only</span>
            {rows.length > limit && (
              <button className="fl-link" onClick={() => setLimit(limit + 20)}>
                Show more ({rows.length - limit})
              </button>
            )}
          </>
        }
      >
        <Grid
          head={[
            "Namespace",
            "Owner",
            "Pods",
            "CPU used",
            "CPU req.",
            "RAM GiB",
            "Req. GiB",
            "Block GiB",
          ]}
          rows={rows.slice(0, limit).map(({ c, ns: n }) => {
            const valid = c.sources.Pods === "ok";
            return [
              <>
                {n.name}
                <small>{c.id}</small>
              </>,
              n.owner ?? (c.sources.Namespaces === "ok" ? "Unassigned" : "—"),
              valid ? n.pods : null,
              fmt(n.cpuUsed ?? null, 2),
              valid ? fmt(n.cpuReq, 2) : null,
              fmt(n.ramUsed ?? null),
              valid ? fmt(n.ramReq) : null,
              c.sources.PVCs === "ok" ? fmt(n.blockGiB, 0) : null,
            ];
          })}
        />
      </Panel>
      <Panel
        title="Virtual machines"
        footer="Ownership uses kmc.ianunruh.com/owner. A namespace or controller name alone does not establish an owner."
      >
        <Grid
          head={["VM", "Status", "Namespace", "Owner"]}
          rows={scopedVMs.map(({ c, v }) => [
            <>
              <Link className="fl-link" to={vmPath(c.id, v)}>
                {v.name}
              </Link>
              <small>{c.id}</small>
            </>,
            v.status,
            v.namespace,
            v.owner ?? "Unassigned",
          ])}
        />
      </Panel>
    </>
  );
}
