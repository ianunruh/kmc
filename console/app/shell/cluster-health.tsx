import { Tooltip } from "@mantine/core";
import type { ClusterInfo } from "~/lib/types";

function probeLabel(c: ClusterInfo): string {
  const latency = c.latencyMs != null ? `${c.latencyMs}ms` : null;
  if (c.reachable) {
    return latency ? `readyz ${latency}` : "reachable";
  }
  const error = c.error || "unreachable";
  return latency ? `${error} · ${latency}` : error;
}

export function ClusterHealth({ clusters }: { clusters: ClusterInfo[] }) {
  return (
    <div className="kmc-clusters" aria-label="Cluster health" role="list">
      {clusters.map((c) => (
        <Tooltip
          key={c.id}
          label={probeLabel(c)}
          withArrow
          events={{ hover: true, focus: true, touch: true }}
        >
          <span
            role="listitem"
            aria-label={`${c.id}, ${c.reachable ? "reachable" : "unreachable"}`}
            tabIndex={0}
            className="kmc-cluster"
          >
            <span className="kmc-health-dot" data-reachable={c.reachable} />
            {c.id}
          </span>
        </Tooltip>
      ))}
    </div>
  );
}
