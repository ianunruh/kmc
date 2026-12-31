import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import {
  IconArrowUpRight,
  IconArrowsDownUp,
  IconChevronRight,
  IconCpu,
  IconDatabase,
  IconDeviceDesktop,
  IconStack2,
  IconServer,
  IconBox,
  IconBolt,
  IconAlertTriangle,
  IconCircleCheck,
  IconInfoCircle,
} from "@tabler/icons-react";
import {
  last,
  ratio,
  reportingScope,
  sum,
  total,
  vmPath,
  type Metric,
  type Problem,
} from "./model";
import {
  count,
  fmt,
  Gauge,
  Grid,
  pair,
  Panel,
  percent,
  Segment,
  Stats,
  type Scope,
} from "./ui";
import { Spark, summed, Trend } from "./trend";

export function Usage({
  scope,
  initial = "cpu",
  overview = false,
}: {
  scope: Scope;
  initial?: "cpu" | "ram";
  overview?: boolean;
}) {
  const [metric, setMetric] = useState<Metric>(initial);
  const [mode, setMode] = useState<"Used" | "Requested">("Used");
  const { stats: s, go } = scope;
  const worker = metric === "cpu" || metric === "ram";
  const cpu = reportingScope(s, "cpu");
  const ram = reportingScope(s, "ram");
  const storage = reportingScope(s, "raw");
  const network = reportingScope(s, "rx");
  const cpuUsed = cpu.reading("cpu");
  const ramUsed = ram.reading("ram");
  const showCpuRequests = cpuUsed == null && cpu.cpuReq != null;
  const showRamRequests = ramUsed == null && ram.ramReq != null;
  const choices = [
    {
      key: "cpu",
      group: cpu,
      label: showCpuRequests ? "CPU requested" : "Worker CPU",
      icon: IconCpu,
      color: "mint",
      value: percent(ratio(cpuUsed ?? cpu.cpuReq, cpu.cpu)),
      detail: fmt(cpuUsed ?? cpu.cpuReq) + " / " + fmt(cpu.cpu, 0) + " cores",
      foot: showCpuRequests
        ? "Usage unavailable"
        : percent(ratio(cpu.cpuReq, cpu.cpu)) + " requested",
    },
    {
      key: "ram",
      group: ram,
      label: showRamRequests ? "RAM requested" : "Worker RAM",
      icon: IconServer,
      color: "blue",
      value: percent(ratio(ramUsed ?? ram.ramReq, ram.ram)),
      detail: fmt(ramUsed ?? ram.ramReq, 0) + " / " + fmt(ram.ram, 0) + " GiB",
      foot: showRamRequests
        ? "Usage unavailable"
        : percent(ratio(ram.ramReq, ram.ram)) + " requested",
    },
    {
      key: "raw",
      group: storage,
      label: "Ceph raw",
      icon: IconStack2,
      color: "violet",
      value: percent(ratio(storage.raw, storage.capacity)),
      detail: fmt(storage.raw) + " / " + fmt(storage.capacity) + " TiB",
      foot:
        storage.capacity != null && storage.raw != null
          ? fmt(storage.capacity - storage.raw) + " TiB raw free"
          : "Capacity unavailable",
    },
    {
      key: "rx",
      group: network,
      label: "Worker uplinks",
      icon: IconArrowsDownUp,
      color: "cyan",
      value: (
        <>
          {fmt(network.reading("rx"), 0)}
          <small> Mb/s in</small>
        </>
      ),
      detail: fmt(network.reading("tx"), 0) + " Mb/s out",
      foot: `${s.reporting}/${s.workers.length} workers reporting`,
    },
  ] as const;
  const controls = (
    <Segment
      label="Trend measure"
      selected={mode}
      options={["Used", "Requested"] as const}
      onChange={setMode}
    />
  );
  const trend = (
    <Trend
      scope={scope}
      metric={
        worker && mode === "Requested" ? (metric === "cpu" ? "cpuReq" : "ramReq") : metric
      }
      actions={worker ? controls : undefined}
      footer={
        overview ? (
          <button
            className="fl-link"
            onClick={() =>
              go(worker ? "Compute" : metric === "raw" ? "Storage" : "Network", {
                metric,
              })
            }
          >
            Details <IconArrowUpRight />
          </button>
        ) : (
          <Segment
            label="Resource"
            options={["CPU", "RAM"] as const}
            selected={metric === "cpu" ? "CPU" : "RAM"}
            onChange={(v) => setMetric(v === "CPU" ? "cpu" : "ram")}
          />
        )
      }
    />
  );
  if (!overview) return trend;
  return (
    <>
      <div className="fl-pulse">
        <span>
          <i className="fl-dot" />
          <b>
            {s.online.length}/{scope.clusters.length}
          </b>{" "}
          connected
        </span>
        <span>
          <IconServer />
          <b>
            {sum(s.online, (c) => c.ready)}/{sum(s.online, (c) => c.nodes)}
          </b>{" "}
          nodes ready
        </span>
        <span>
          <IconBox />
          <b>{s.count("Pods", "running") ?? "—"}</b> pods running
        </span>
        <span>
          <IconDeviceDesktop />
          <b>{pair(s.count("VMs", "on"), s.count("VMs", "vms"))}</b> VMs running
        </span>
        <span>
          <IconDatabase />
          <b>{pair(s.count("Databases", "healthyDb"), s.count("Databases", "db"))}</b> DBs
          healthy
        </span>
        <span>
          <IconBolt />
          <b>{pair(s.cacheCount("readyCaches"), s.cacheCount("caches"))}</b> caches ready
        </span>
      </div>
      <div className="fl-metrics">
        {choices.map(({ key, group, label, value, icon: Icon, color, detail, foot }) => (
          <button
            key={key}
            className="fl-metric"
            style={{ "--ink": `var(--${color})` } as React.CSSProperties}
            aria-pressed={metric === key}
            onClick={() => {
              setMetric(key);
              setMode("Used");
            }}
          >
            <span>
              <Icon />
              {label}
            </span>
            <strong>{value}</strong>
            <small>{detail}</small>
            {group.online.some((c) => c.pending) &&
            !group.online.some((c) => c.history[key]) ? (
              <span className="fl-missing">Loading…</span>
            ) : (
              <Spark color={color} values={summed(group.online, key)} />
            )}
            {group.online.length < scope.clusters.length && (
              <small className="fl-warn">
                {group.online.length === 1
                  ? group.online[0].id + " only"
                  : group.online.length + "/" + scope.clusters.length + " clusters"}
              </small>
            )}
            <small
              className={key === "rx" && s.reporting < s.workers.length ? "fl-warn" : ""}
            >
              {foot}
            </small>
          </button>
        ))}
      </div>
      <div className="fl-split">
        {trend}
        <Queue scope={scope} compact />
      </div>
    </>
  );
}

export function Overview({ scope }: { scope: Scope }) {
  const { stats: s, clusters, go } = scope;
  const owners = s.count("VMs", "ownedVMs");
  const guests = s.count("Guests", "guests");
  const installed = s.online.filter((c) => c.sources.Guests === "ok");
  return (
    <>
      <Usage scope={scope} overview />
      <Panel
        title="Clusters"
        actions={<small>Fill shows use · marker shows CPU and RAM requests</small>}
        footer={
          <>
            <span>
              {s.workers.length} workers ·{" "}
              {sum(s.online, (c) => c.nodes) - s.workers.length} control plane ·{" "}
              {s.workers.filter((n) => n.kvm).length} KVM hosts
            </span>
            <span>
              {s.reporting}/{s.workers.length} workers reporting uplink traffic
            </span>
          </>
        }
      >
        <Grid
          head={[
            "Cluster",
            "Ready",
            "CPU",
            "Memory",
            "Ceph raw",
            "Uplink RX / TX (Mb/s)",
            "Review",
          ]}
          rows={clusters.map((c) => {
            const cpu = sum(c.workers, (n) => n.cpu),
              ram = sum(c.workers, (n) => n.ram);
            const name = (
              <button
                className="fl-link"
                onClick={() => go("Overview", { cluster: c.id })}
              >
                {c.id}
                <IconChevronRight />
              </button>
            );
            if (c.sources.Nodes !== "ok")
              return [
                name,
                <span key="status" className="fl-warn">
                  {c.pending ? "Loading…" : c.sources.Nodes}
                </span>,
                null,
                null,
                null,
                null,
                null,
              ];
            return [
              name,
              pair(c.ready, c.nodes),
              <Gauge
                key="cpu"
                value={ratio(last(c, "cpu"), cpu)}
                marker={
                  c.sources.Pods === "ok"
                    ? ratio(
                        sum(c.workers, (n) => n.cpuReq),
                        cpu,
                      )
                    : null
                }
              />,
              <Gauge
                key="memory"
                value={ratio(last(c, "ram"), ram)}
                marker={
                  c.sources.Pods === "ok"
                    ? ratio(
                        sum(c.workers, (n) => n.ramReq),
                        ram,
                      )
                    : null
                }
                color="blue"
              />,
              <Gauge
                key="storage"
                value={ratio(last(c, "raw"), c.counts.rawCapacity)}
                color="violet"
              />,
              fmt(last(c, "rx"), 0) + " / " + fmt(last(c, "tx"), 0),
              <button
                key="review"
                className={c.problems.length ? "fl-tag fl-warn" : "fl-link"}
                onClick={() => go("Health", { cluster: c.id })}
              >
                {c.pending && !c.problems.length
                  ? "Checking…"
                  : c.problems.length + " items"}
              </button>,
            ];
          })}
        />
      </Panel>
      <Stats
        items={[
          [
            "Ownership",
            pair(owners, s.count("VMs", "vms")),
            "VMs with owner tags",
            () => go("Ownership"),
          ],
          [
            "Storage",
            (s.count("PVCs", "claims") ?? "—") + " PVCs",
            `${s.count("Volumes", "volumes") ?? "—"} volumes · ${s.count("Buckets", "buckets") ?? "—"} buckets`,
            () => go("Storage"),
          ],
          [
            "Network",
            (s.count("VPCs", "VPCs") ?? "—") + " VPCs",
            `${s.count("Services", "lb") ?? "—"} LBs · ${s.count("HTTPRoutes", "routes") ?? "—"} routes`,
            () => go("Network"),
          ],
          [
            "Guest clusters",
            guests ??
              (installed.length ? sum(installed, (c) => c.counts.guests ?? 0) : "—"),
            installed.length
              ? sum(installed, (c) => c.counts.paused ?? 0) +
                " paused · " +
                installed.length +
                " reporting"
              : clusters.some((c) => c.pending === "inventory")
                ? "Checking Cluster API…"
                : "Cluster API unavailable",
            () => go("Compute"),
          ],
        ]}
      />
    </>
  );
}

function ProblemDetail({
  problem: p,
  scope,
}: {
  problem: Problem & { id: string };
  scope: Scope;
}) {
  const ns = p.resource.split("/")[0];
  const cluster = scope.stats.online.find((c) => c.id === p.id);
  const owner =
    cluster?.vms.find((v) => p.href === vmPath(cluster.id, v))?.owner ??
    (p.resource.includes("/")
      ? cluster?.namespaces.find((n) => n.name === ns)?.owner
      : undefined);
  return (
    <div className="fl-evidence">
      <b>{p.resource}</b>
      {owner && <small>Owner · {owner}</small>}
      <span>{p.evidence}</span>
      <span className="fl-muted">{p.action}</span>
      {p.href ? (
        <Link className="fl-link" to={p.href}>
          Open resource <IconArrowUpRight />
        </Link>
      ) : (
        p.tab !== "Health" && (
          <button
            className="fl-link"
            onClick={() =>
              scope.go(p.tab, {
                cluster: p.id,
                namespace: p.tab === "Ownership" ? ns : null,
                metric:
                  p.tab === "Storage" && p.title.startsWith("Volume ") ? "volume" : null,
              })
            }
          >
            Inspect {p.tab.toLowerCase()} <IconArrowUpRight />
          </button>
        )
      )}
    </div>
  );
}

function Queue({ scope, compact = false }: { scope: Scope; compact?: boolean }) {
  const [params] = useSearchParams();
  const { stats: s, go } = scope;
  const groups = new Map<string, typeof s.problems>();
  for (const p of s.problems) {
    const key = [p.id, p.title, p.level].join("|");
    const group = groups.get(key) ?? [];
    group.push(p);
    groups.set(key, group);
  }
  const rows = Array.from(groups.entries());
  const target = params.get("issue");
  if (!compact && target)
    rows.sort(([a], [b]) => Number(b === target) - Number(a === target));
  return (
    <Panel
      title={compact ? "Needs attention" : "Review queue"}
      actions={
        compact ? (
          <button className="fl-link" onClick={() => go("Health")}>
            View all ({s.problems.length}) <IconArrowUpRight />
          </button>
        ) : (
          <small>{s.problems.length} findings · grouped by cluster and symptom</small>
        )
      }
    >
      {!rows.length && (
        <div className="fl-empty">
          {scope.clusters.some((c) => c.pending) ? (
            "Checking workloads and alerts…"
          ) : (
            <>
              <IconCircleCheck /> No issues from reporting sources
            </>
          )}
        </div>
      )}
      {(compact ? rows.slice(0, 4) : rows).map(([key, problems]) => {
        const p = problems[0];
        const body = (
          <>
            <span className={"fl-symbol fl-" + p.level}>
              {p.level === "review" ? <IconInfoCircle /> : <IconAlertTriangle />}
            </span>
            <span className="fl-what">
              <b>{p.title}</b>
              <small>
                {p.id} · {p.level === "critical" ? "critical · " : ""}
                {problems.length > 1 ? problems.length + " resources" : p.resource}
              </small>
            </span>
            <IconChevronRight />
          </>
        );
        return compact ? (
          <button
            key={key}
            className="fl-issue"
            onClick={() => go("Health", { issue: key })}
          >
            {body}
          </button>
        ) : (
          <details key={key + String(target === key)} open={target === key}>
            <summary className="fl-issue">{body}</summary>
            {problems.map((item, i) => (
              <ProblemDetail problem={item} scope={scope} key={i} />
            ))}
          </details>
        );
      })}
    </Panel>
  );
}

export function Health({ scope }: { scope: Scope }) {
  const { stats: s } = scope;
  const all = total(
    ["Deployments", "StatefulSets", "DaemonSets"].map((k) => s.count(k, k)),
  );
  return (
    <>
      <Stats
        items={[
          [
            "Pods ready",
            pair(s.count("Pods", "readyPods"), s.count("Pods", "running")),
            (s.count("Pods", "pending") ?? "—") + " pending",
          ],
          [
            "Below target",
            all == null
              ? "—"
              : pair(
                  sum(s.online, (c) => c.counts.deficits ?? 0),
                  all,
                ),
            "Workload controllers",
          ],
          [
            "Data services",
            pair(s.count("Databases", "healthyDb"), s.count("Databases", "db")) + " DBs",
            pair(s.cacheCount("readyCaches"), s.cacheCount("caches")) + " caches ready",
          ],
          [
            "VM failures",
            s.count("VMs", "vmFailures") ?? "—",
            (s.count("VMs", "off") ?? "—") + " off by policy",
          ],
        ]}
      />
      <Queue scope={scope} />
      <Panel
        title="Workload checks"
        footer="Counts cover running pods and active controllers. Completed pods and halted VMs are excluded from failure checks."
      >
        <Grid
          head={[
            "Cluster",
            "Deployments",
            "StatefulSets",
            "DaemonSets",
            "Pending pods",
            "Waiting",
          ]}
          rows={s.online.map((c) => [
            c.id,
            ...["Deployments", "StatefulSets", "DaemonSets"].map((k) => count(c, k, k)),
            count(c, "Pods", "pending"),
            count(c, "Pods", "waiting"),
          ])}
        />
      </Panel>
    </>
  );
}
