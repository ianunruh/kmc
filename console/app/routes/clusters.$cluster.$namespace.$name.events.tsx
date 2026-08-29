import type { Route } from "./+types/clusters.$cluster.$namespace.$name.events";
import { EventsPanel } from "~/ui";
import { getKubeCluster, kubeClusterEventMatch } from "~/clusters/clusters.server";
import { listMatchingEvents } from "~/lib/k8s/events.server";
import { tracedLoader } from "~/lib/request-traces.server";

export const loader = tracedLoader(async ({ params }: Route.LoaderArgs) => {
  const { cluster, namespace, name } = params;
  if (!cluster || !namespace || !name) {
    throw new Response("Missing path params", { status: 400 });
  }

  const kubeCluster = await getKubeCluster(cluster, namespace, name);
  const events = await listMatchingEvents({
    cluster,
    namespace,
    match: kubeClusterEventMatch(kubeCluster),
  });

  return { events };
});

export default function ClusterEventsTab({ loaderData }: Route.ComponentProps) {
  return (
    <EventsPanel
      events={loaderData.events}
      showKind
      emptyMessage="No events found for this cluster or its machines."
    />
  );
}
