import { Outlet } from "react-router";
import { useActivityRefresh } from "~/lib/refresh";
import { RouteError } from "~/ui/route-error";
import type { Route } from "./+types/content";

export default function Content() {
  return <Outlet />;
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  useActivityRefresh(0);
  return <RouteError error={error} />;
}
