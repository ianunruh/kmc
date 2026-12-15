const STATUS_COLORS: Record<string, string> = {
  Running: "teal",
  Ready: "teal",
  Established: "teal",
  Succeeded: "teal",
  Complete: "teal",
  Active: "cyan",
  Connect: "yellow",
  OpenSent: "yellow",
  OpenConfirm: "yellow",
  Idle: "gray",
  Bound: "teal",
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

export function StatusBadge({ status }: { status: string }) {
  const color = STATUS_COLORS[status] ?? "gray";
  const ink = color === "teal" ? "var(--kmc-success)" : `var(--mantine-color-${color}-3)`;
  return (
    <span className="kmc-status" style={{ color: ink }}>
      {status || "Unknown"}
    </span>
  );
}
