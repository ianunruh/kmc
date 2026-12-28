import { Outlet } from "react-router";
import { RouteError } from "~/ui/route-error";
import type { Route } from "./+types/content";

export default function Content() {
  return <Outlet />;
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  return <RouteError error={error} />;
}
