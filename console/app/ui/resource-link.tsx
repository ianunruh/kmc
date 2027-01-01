import { Anchor } from "@mantine/core";
import type { ReactNode } from "react";
import { ScopedLink as Link } from "~/shell/scope";
import { StatusBadge } from "./status-badge";

/** In-console link to another resource or filtered list view. */
export function ResourceLink({
  to,
  children,
  dimmed = false,
  underline = "hover",
  size = "sm",
}: {
  to: string;
  children: ReactNode;
  /** Softer style for secondary identity fields (cluster, namespace). */
  dimmed?: boolean;
  underline?: "always" | "hover" | "never";
  size?: "xs" | "sm" | "md" | "lg" | "xl";
}) {
  return (
    <Anchor
      className="kmc-resource-link"
      data-dimmed={dimmed || undefined}
      component={Link}
      to={to}
      size={size}
      fw={dimmed ? 400 : 600}
      underline={underline}
    >
      {children}
    </Anchor>
  );
}

/** Link the primary badge to the inventory and keep a distinct raw phase visible. */
export function ResourceStatus({
  resource: { cluster, status, phase },
  listPath,
}: {
  resource: { cluster: string; status?: string; phase?: string };
  listPath: (filters: { cluster: string; status?: string; phase?: string }) => string;
}) {
  const primary = status || phase;
  if (!primary) return null;
  return (
    <>
      <ResourceLink
        to={listPath(status ? { cluster, status } : { cluster, phase })}
        underline="never"
      >
        <StatusBadge status={primary} title={status ? "Status" : "Phase"} />
      </ResourceLink>
      {phase && phase !== primary && <StatusBadge status={phase} title="Phase" />}
    </>
  );
}
