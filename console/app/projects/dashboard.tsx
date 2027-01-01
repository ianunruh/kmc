import { Alert, Progress, SegmentedControl, Text } from "@mantine/core";
import {
  IconActivity,
  IconAlertTriangle,
  IconArrowRight,
  IconChartBar,
  IconCheck,
  IconChevronRight,
  IconCircleCheck,
  IconClock,
  IconInfoCircle,
  IconMapPin,
  IconStack2,
} from "@tabler/icons-react";
import { useState } from "react";
import { namespacePath } from "~/lib/format";
import { formatQuotaQuantity } from "~/namespaces/quantity";
import { capacityColor } from "~/namespaces/quota";
import { services } from "~/shell/navigation";
import { ScopedLink as Link } from "~/shell/scope";
import { RelativeTime } from "~/ui/relative-time";
import type { ProjectDashboardData } from "./dashboard.server";

type Props = { data: ProjectDashboardData };

function Resources({ data }: Props) {
  return (
    <section className="kmc-panel project-panel">
      <header>
        <h2>
          <IconStack2 />
          Resources
        </h2>
        <Link to="/topology">
          Network map <IconArrowRight size={14} />
        </Link>
      </header>
      <div className="project-resources">
        {Object.entries(data.counts).map(([path, count]) => {
          const service = services.find((s) => s.to === path)!;
          return (
            <Link to={path === "/dev-boxes" ? path + "?owner=*" : path} key={path}>
              <service.icon size={18} stroke={1.7} />
              {service.label}
              {count !== 0 && (
                <strong title={count == null ? "Inventory unavailable" : undefined}>
                  {count ?? "—"}
                </strong>
              )}
            </Link>
          );
        })}
      </div>
      <footer>Virtual machine totals include Dev Boxes.</footer>
    </section>
  );
}

function Capacity({ data }: Props) {
  const { quotas, requests, quotaState } = data;
  const [selected, setSelected] = useState("");
  const quota = quotas.find((q) => q.name === selected) ?? quotas[0];
  return (
    <section className="kmc-panel project-panel">
      <header>
        <h2>
          <IconChartBar />
          Capacity
        </h2>
        {quotas.length > 1 && (
          <select
            aria-label="Resource quota"
            value={quota.name}
            onChange={(e) => setSelected(e.currentTarget.value)}
          >
            {quotas.map((q) => (
              <option key={q.name} value={q.name}>
                {q.name}
              </option>
            ))}
          </select>
        )}
      </header>
      {quota?.resources.length ? (
        <>
          <div className="project-limits">
            {quota.resources.map((row) => {
              const used = formatQuotaQuantity(row.used, row.unitKind);
              const hard = formatQuotaQuantity(row.hard, row.unitKind);
              const value = row.percent;
              const color = capacityColor(value);
              return (
                <div key={row.name}>
                  <div className="project-limit">
                    <span title={row.name}>{row.label}</span>
                    <span>
                      {used} <span className="project-muted">/ {hard}</span>
                    </span>
                    <Text span c={color} size="xs" fw={600}>
                      {value == null ? "—" : Math.floor(value) + "%"}
                    </Text>
                  </div>
                  {value !== null && (
                    <Progress
                      size="sm"
                      color={`var(--mantine-color-${color}-text)`}
                      value={Math.min(100, Math.max(0, value))}
                      aria-label={row.label + " quota used"}
                    />
                  )}
                </div>
              );
            })}
          </div>
          <footer>Used / limit · {quota.name}</footer>
        </>
      ) : (
        <>
          <dl className="project-requests">
            <div>
              <dt>CPU requested</dt>
              <dd>
                {requests.cpu == null
                  ? "—"
                  : requests.cpu + (requests.cpu === "1" ? " core" : " cores")}
              </dd>
            </div>
            <div>
              <dt>Memory requested</dt>
              <dd>{formatQuotaQuantity(requests.memory, "memory")}</dd>
            </div>
            <div>
              <dt>Storage requested</dt>
              <dd>{formatQuotaQuantity(requests.storage, "storage")}</dd>
            </div>
          </dl>
          <footer>
            {quotaState === "ok"
              ? "No quota limits set."
              : quotaState === "forbidden"
                ? "No access to quotas."
                : "Quota information unavailable."}{" "}
            Requests cover active pod containers and volume claims.
          </footer>
        </>
      )}
    </section>
  );
}

function Health({ data }: Props) {
  const { problems, healthPartial, problemCount } = data;
  return (
    <section className="kmc-panel project-panel">
      <header>
        <h2>
          <IconActivity />
          Health
        </h2>
        {problemCount > 0 && (
          <span className="project-warning">{problemCount} to review</span>
        )}
      </header>
      {!problems.length && (
        <div className="project-healthy">
          {healthPartial ? (
            <IconInfoCircle color="var(--mantine-color-dimmed)" size={24} />
          ) : (
            <IconCircleCheck color="var(--kmc-success)" size={24} />
          )}
          <div>
            <strong>
              {healthPartial ? "Some checks unavailable" : "No issues detected"}
            </strong>
            <p>
              {healthPartial
                ? "Only resources with available inventory were checked."
                : "Checked workloads, volume claims, databases, caches and routers."}
            </p>
          </div>
        </div>
      )}
      {problems.map((problem, i) => {
        const name = problem.resource.replace(data.namespace + "/", "");
        return (
          <div key={i} className="project-problem">
            <IconAlertTriangle
              size={17}
              color={
                problem.level === "critical"
                  ? "var(--mantine-color-red-text)"
                  : "var(--mantine-color-orange-text)"
              }
            />
            <div>
              <strong>{problem.title}</strong>
              <p>
                {problem.href ? <Link to={problem.href}>{name}</Link> : name} ·{" "}
                {problem.evidence}
              </p>
              <p>{problem.action}</p>
            </div>
          </div>
        );
      })}
      {problemCount > problems.length && (
        <footer>Showing the first {problems.length} issues.</footer>
      )}
    </section>
  );
}

function Activity({ data }: Props) {
  const [filter, setFilter] = useState("All");
  const rows = filter === "All" ? data.recent : data.warnings;
  return (
    <section className="kmc-panel project-panel">
      <header>
        <h2>
          <IconClock />
          Recent events
        </h2>
        {data.eventState === "ok" && (
          <SegmentedControl
            size="xs"
            aria-label="Event type"
            data={["All", "Warnings"]}
            value={filter}
            onChange={setFilter}
          />
        )}
      </header>
      {!rows.length && (
        <p className="project-empty">
          {data.eventState === "forbidden"
            ? "No access to project events."
            : data.eventState !== "ok"
              ? "Project events unavailable."
              : filter === "All"
                ? "No recent events in this project."
                : "No recent warnings."}
        </p>
      )}
      {rows.map((event, index) => (
        <details key={event.id || index} className="project-event">
          <summary>
            {event.type === "Warning" ? (
              <IconAlertTriangle
                aria-label="Warning"
                className="project-warning"
                size={17}
              />
            ) : (
              <IconCheck aria-label="Normal" size={16} />
            )}
            <div>
              <strong>{event.reason}</strong>
              {event.count > 1 && <small> ×{event.count}</small>}
              <p>
                {[event.involvedKind, event.involvedName].filter(Boolean).join(" · ")}
              </p>
            </div>
            <RelativeTime value={event.lastTimestamp ?? event.firstTimestamp} />
            <IconChevronRight size={14} />
          </summary>
          <p>{event.message || event.source || "No additional details."}</p>
        </details>
      ))}
    </section>
  );
}

export function ProjectDashboard({ data }: Props) {
  return (
    <>
      <div className="project-meta">
        <IconMapPin size={15} />
        {data.cluster}
        <span>
          Updated <RelativeTime value={data.observed} />
        </span>
        {data.managed && (
          <Link to={namespacePath({ cluster: data.cluster, name: data.namespace })}>
            Namespace details <IconArrowRight size={14} />
          </Link>
        )}
      </div>
      {(data.denied.length > 0 || data.unavailable.length > 0) && (
        <Alert color="yellow" variant="light" icon={<IconAlertTriangle size={18} />}>
          {data.denied.length > 0 && "No access to " + data.denied.join(", ") + ". "}
          {data.unavailable.length > 0 &&
            "Could not load " + data.unavailable.join(", ") + ". "}
          A dash means the count is unavailable.
        </Alert>
      )}
      <div className="project-grid">
        <Resources data={data} />
        <Capacity data={data} />
        <Activity data={data} />
        <Health data={data} />
      </div>
    </>
  );
}
