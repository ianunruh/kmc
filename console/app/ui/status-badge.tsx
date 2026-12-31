const STATUS_COLORS: Record<string, string> = {
  Running: "teal",
  Accepted: "teal",
  "Not accepted": "orange",
  Missing: "orange",
  Ready: "teal",
  Progressing: "yellow",
  Degraded: "red",
  Established: "teal",
  Succeeded: "teal",
  Complete: "teal",
  Active: "cyan",
  Connect: "yellow",
  OpenSent: "yellow",
  OpenConfirm: "yellow",
  Idle: "gray",
  Bound: "teal",
  Configured: "teal",
  Publishing: "yellow",
  "Waiting for IP": "yellow",
  "Name in use": "red",
  "Unsupported domain": "red",
  "Update failed": "red",
  Conflict: "red",
  Associated: "teal",
  Held: "yellow",
  Available: "teal",
  Provisioned: "cyan",
  Starting: "yellow",
  Provisioning: "yellow",
  WaitingForVolumeBinding: "yellow",
  Pending: "yellow",
  InProgress: "yellow",
  Migrating: "cyan",
  Paused: "grape",
  Stopping: "orange",
  Terminating: "orange",
  Deleting: "orange",
  Stale: "orange",
  NotReady: "orange",
  SchedulingDisabled: "orange",
  Suspended: "gray",
  Released: "orange",
  Stopped: "gray",
  Deleted: "gray",
  Error: "red",
  Failed: "red",
  CrashLoopBackOff: "red",
  Unknown: "gray",
};

export function StatusBadge({
  status,
  title,
  prefix,
}: {
  status: string;
  title?: string;
  prefix?: string;
}) {
  const color = STATUS_COLORS[status] ?? "gray";
  return (
    <span
      className="kmc-status"
      title={title}
      style={{ color: `var(--mantine-color-${color}-text)` }}
    >
      {prefix && `${prefix} `}
      {status || "Unknown"}
    </span>
  );
}
