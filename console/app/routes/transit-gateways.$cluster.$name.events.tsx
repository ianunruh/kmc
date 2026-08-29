import type { Route } from "./+types/transit-gateways.$cluster.$name.events";
import { EventsPanel } from "~/ui";
import { listResourceEvents } from "~/lib/k8s/events.server";
import { tracedLoader } from "~/lib/request-traces.server";

export const loader = tracedLoader(async ({ params }: Route.LoaderArgs) => {
  const { cluster, name } = params;
  if (!cluster || !name) {
    throw new Response("Missing path params", { status: 400 });
  }

  const events = await listResourceEvents({
    cluster,
    name,
    kinds: ["TransitGateway"],
  });

  return { events };
});

export default function TransitGatewayEventsTab({ loaderData }: Route.ComponentProps) {
  return (
    <EventsPanel
      events={loaderData.events}
      showKind
      emptyMessage="No events found for this transit gateway."
    />
  );
}
