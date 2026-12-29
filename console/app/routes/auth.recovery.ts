import { confirmRecovery } from "~/lib/auth/recovery.server";
import type { Route } from "./+types/auth.recovery";

export function action({ request }: Route.ActionArgs) {
  return confirmRecovery(request);
}

export function loader({ request }: Route.LoaderArgs) {
  return confirmRecovery(request);
}
