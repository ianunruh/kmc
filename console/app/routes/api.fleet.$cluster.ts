import { data } from "react-router";
import type { Route } from "./+types/api.fleet.$cluster";
import { fleetUpdate } from "~/fleet/fleet.server";

export async function loader({ request, params }: Route.LoaderArgs) {
  const cluster = await fleetUpdate(params.cluster, new URL(request.url).searchParams);
  return data(cluster, { headers: { "Cache-Control": "private, no-store" } });
}
