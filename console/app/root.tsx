import { useIsomorphicEffect } from "@mantine/hooks";
import { Links, Meta, Outlet, Scripts, ScrollRestoration } from "react-router";
import { ColorSchemeScript, MantineProvider, mantineHtmlProps } from "@mantine/core";
import { Notifications } from "@mantine/notifications";

import type { Route } from "./+types/root";
import { consoleVariables, theme } from "./theme";
import { RouteError } from "~/ui/route-error";
import { AppChrome, AuthLayout } from "./shell/app-chrome";
import { loadCatalog } from "./apps/catalog.server";
import type { AppShortcut } from "./apps/shortcuts";
import { sessionError } from "./lib/auth/session-error";
import { completeSignIn } from "./lib/auth/sign-in";
import { SessionPrompt } from "./ui/session-prompt";
import { getClusterIdentity } from "./lib/k8s/cluster-config.server";
import { listClusters } from "./lib/k8s/cluster-health.server";
import { RefreshProvider } from "./lib/refresh";
import { readTimeZone } from "./lib/time";
import { TimeZoneProvider } from "./lib/time-zone";
import type { ClusterInfo } from "./lib/types";
import { authMiddleware, getRequestSession } from "./lib/auth/middleware.server";
import { getAuthMode } from "./lib/auth/mode.server";
import { isPublicPath } from "./lib/auth/paths.server";
import type { AuthMode, SessionUser } from "./lib/auth/types";
import { serverPerformanceMiddleware } from "./performance/performance.server";

import "@fontsource-variable/ibm-plex-sans";
import "@fontsource/geist-mono/400.css";
import "@fontsource/geist-mono/500.css";
import "@fontsource/geist-mono/600.css";
import "@fontsource/geist-mono/700.css";
import "@mantine/core/styles.css";
import "@mantine/notifications/styles.css";
import "./app.css";
import "./shell/shell.css";

export const links: Route.LinksFunction = () => [
  { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
  { rel: "icon", href: "/favicon.ico", sizes: "32x32" },
  { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
];

export const middleware: Route.MiddlewareFunction[] = [
  serverPerformanceMiddleware,
  authMiddleware as Route.MiddlewareFunction,
];

export type RootLoaderData = {
  clusters: ClusterInfo[];
  apps: AppShortcut[];
  statusUrl?: string;
  authMode: AuthMode;
  user: SessionUser | null;
  timeZone: string;
  now: number;
};

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const publicAuth = isPublicPath(url.pathname);

  // Keep the console available without a catalog. Never expose destinations
  // on the public sign-in routes.
  const [clusters, catalog] = await Promise.all([
    publicAuth ? [] : listClusters().catch(() => []),
    publicAuth ? null : loadCatalog().catch(() => null),
  ]);
  return {
    statusUrl: catalog?.statusUrl,
    apps: (catalog?.apps ?? []).map(({ name, url, region, icon, access }) => ({
      name,
      url,
      region,
      icon,
      access,
    })),
    clusters: clusters.map((c) => ({
      ...c,
      displayName: getClusterIdentity(c.id)?.displayName,
    })),
    authMode: getAuthMode(),
    user: getRequestSession()?.user ?? null,
    timeZone: readTimeZone(request.headers.get("cookie")),
    now: Date.now(),
  } satisfies RootLoaderData;
}

export function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" {...mantineHtmlProps}>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <ColorSchemeScript defaultColorScheme="auto" />
        <Meta />
        <Links />
      </head>
      <body>
        <MantineProvider
          theme={theme}
          cssVariablesResolver={consoleVariables}
          defaultColorScheme="auto"
        >
          <Notifications position="top-right" />
          {children}
        </MantineProvider>
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App({ loaderData }: Route.ComponentProps) {
  const signedIn = !!loaderData.user;
  useIsomorphicEffect(() => {
    if (signedIn) completeSignIn();
  }, [signedIn]);

  return (
    <TimeZoneProvider initialTimeZone={loaderData.timeZone} initialNow={loaderData.now}>
      <RefreshProvider>
        <AppChrome
          clusters={loaderData.clusters}
          apps={loaderData.apps}
          authMode={loaderData.authMode}
          user={loaderData.user}
        >
          <Outlet />
        </AppChrome>
      </RefreshProvider>
    </TimeZoneProvider>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const title = sessionError(error);
  if (title) {
    return (
      <AuthLayout>
        <SessionPrompt title={title} fullPage />
      </AuthLayout>
    );
  }
  return (
    <main style={{ padding: 24 }}>
      <RouteError error={error} />
    </main>
  );
}
