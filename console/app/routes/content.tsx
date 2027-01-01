import { Outlet, useLocation } from "react-router";
import { useActivityRefresh } from "~/lib/refresh";
import { RouteError } from "~/ui/route-error";
import type { Route } from "./+types/content";

export default function Content() {
  const { pathname, search } = useLocation();
  // Creation forms initialize their placement once. A scope switch starts a
  // fresh form and must not submit stale values to the previous region.
  return <Outlet key={/^\/[^/]+\/create$/.test(pathname) ? search : undefined} />;
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  useActivityRefresh(0);
  return <RouteError error={error} />;
}
