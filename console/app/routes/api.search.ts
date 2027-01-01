import { data } from "react-router";
import type { Route } from "./+types/api.search";
import { listProjectOptions } from "~/namespaces/namespaces.server";
import { searchInventory } from "~/shell/search.server";

export async function loader({ request, url }: Route.LoaderArgs) {
  const headers = { "Cache-Control": "private, no-store" };
  if (url.searchParams.has("projects")) {
    const cluster = url.searchParams.get("cluster") ?? undefined;
    return data(
      { mode: "project" as const, ...(await listProjectOptions(cluster)) },
      { headers },
    );
  }
  return data(
    { mode: "search" as const, ...(await searchInventory(request.signal)) },
    { headers },
  );
}
