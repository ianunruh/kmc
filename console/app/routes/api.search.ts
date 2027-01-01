import { data } from "react-router";
import type { Route } from "./+types/api.search";
import { listNamespaces } from "~/namespaces/namespaces.server";
import { listClusterIds } from "~/lib/k8s/cluster-config.server";
import { searchInventory } from "~/shell/search.server";

export async function loader({ request, url }: Route.LoaderArgs) {
  const headers = { "Cache-Control": "private, no-store" };
  if (url.searchParams.has("projects")) {
    const cluster = url.searchParams.get("cluster") ?? undefined;
    if (cluster && !listClusterIds().includes(cluster))
      return data(
        { mode: "project" as const, items: [], partial: [cluster] },
        { headers },
      );
    const { items, clusters } = await listNamespaces(cluster);
    return data(
      {
        mode: "project" as const,
        items: items.map(({ cluster, name }) => ({ cluster, name })),
        partial: clusters.filter((c) => !c.reachable).map((c) => c.id),
      },
      { headers },
    );
  }
  return data(
    { mode: "search" as const, ...(await searchInventory(request.signal)) },
    { headers },
  );
}
