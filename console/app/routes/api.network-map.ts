import { data } from "react-router";
import { networkMap } from "~/fleet/fleet.server";
import type { Route } from "./+types/api.network-map";

export async function loader({ url }: Route.LoaderArgs) {
  const view = url.searchParams.get("view");
  if (view !== "backbone" && view !== "wan") {
    throw new Response("Unknown network map", { status: 400 });
  }
  return data(await networkMap(view), {
    headers: { "Cache-Control": "private, no-store" },
  });
}
