import { redirect } from "react-router";
import type { Route } from "./+types/vms.$cluster.$namespace.$name.access";
import { vmPath } from "~/lib/format";

// Keep existing VM and Dev Box bookmarks working after the move to Overview.
export function loader({ params }: Route.LoaderArgs) {
  return redirect(vmPath(params));
}
