import { Alert, Stack } from "@mantine/core";
import { useMemo } from "react";
import type { Route } from "./+types/topology._index";
import { pageTitle } from "~/lib/brand";
import { ConsolePaper, PageHeader } from "~/ui";
import { clusterFromRequest } from "~/lib/search-params";
import { useListFilters } from "~/lib/use-list-filters";
import { NetworkGraph } from "~/topology/network-graph";
import { listNetworkTopology } from "~/topology/topology.server";
import type { TopologyEdge, TopologyNetworkNode, TopologyVmNode } from "~/lib/types";

export function meta(_args: Route.MetaArgs) {
  return [{ title: pageTitle("Network map") }];
}

export async function loader({ request }: Route.LoaderArgs) {
  return listNetworkTopology(clusterFromRequest(request));
}

export default function TopologyPage({ loaderData }: Route.ComponentProps) {
  const { topology, clusters } = loaderData;
  const { filters } = useListFilters();

  const filtered = useMemo(() => {
    const cluster = filters.cluster;
    const namespace = filters.namespace;

    const vms = topology.vms.filter((v) => {
      if (cluster && v.cluster !== cluster) return false;
      if (namespace && v.namespace !== namespace) return false;
      return true;
    });
    const vmIds = new Set(vms.map((v) => v.id));

    const networks = topology.networks.filter((n) => {
      if (cluster && n.cluster !== cluster) return false;
      if (n.kind === "transitgateway") {
        // Cluster-scoped: keep when unfiltered, or when a spoke VM in-scope
        // is attached (so a namespace filter still shows the hub).
        if (!namespace) return true;
        return topology.edges.some((e) => e.networkId === n.id && vmIds.has(e.vmId));
      }
      if (namespace && n.namespace !== namespace) return false;
      return true;
    });

    const netIds = new Set(networks.map((n) => n.id));
    const edges = topology.edges.filter(
      (e) => netIds.has(e.networkId) && vmIds.has(e.vmId),
    );

    // Keep all NADs in scope so empty VPCs still appear. TransitGateway hubs
    // with no in-scope attachments drop out when a namespace is selected.
    return { networks, vms, edges } satisfies {
      networks: TopologyNetworkNode[];
      vms: TopologyVmNode[];
      edges: TopologyEdge[];
    };
  }, [
    topology.networks,
    topology.vms,
    topology.edges,
    filters.cluster,
    filters.namespace,
  ]);

  const unreachable = clusters.filter((c) => !c.reachable);
  const scoped = Boolean(filters.cluster && filters.namespace);
  const edgeCount = filtered.edges.length;
  const description = scoped
    ? `${filtered.networks.length} network${filtered.networks.length === 1 ? "" : "s"} · ${filtered.vms.length} VM${filtered.vms.length === 1 ? "" : "s"} · ${edgeCount} link${edgeCount === 1 ? "" : "s"}`
    : "Select a region and project to focus the graph (or browse all reachable resources)";

  return (
    <Stack gap="md">
      <PageHeader title="Network map" description={description} />

      {unreachable.map((c) => (
        <Alert key={c.id} color="red" title={`${c.id}: unreachable`} variant="light">
          {c.error}
        </Alert>
      ))}

      <ConsolePaper>
        <NetworkGraph
          networks={filtered.networks}
          vms={filtered.vms}
          edges={filtered.edges}
        />
      </ConsolePaper>
    </Stack>
  );
}
