import type { Route } from "./+types/caches.$cluster.$namespace.$name.events";
import { getCache } from "~/caches/caches.server";
import { listResourceEvents } from "~/lib/k8s/events.server";
import { EventsPanel } from "~/ui";

export async function loader({ params }: Route.LoaderArgs) {
  const c = await getCache(params);
  return listResourceEvents({
    ...params,
    kinds:
      c.kind === "Valkey"
        ? ["Valkey", "StatefulSet", "Service"]
        : ["Deployment", "Service"],
  });
}
export default function CacheEvents({ loaderData }: Route.ComponentProps) {
  return <EventsPanel events={loaderData} showKind />;
}
