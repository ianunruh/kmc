import { AsyncLocalStorage } from "node:async_hooks";
import { redirect } from "react-router";
import { runWithActor, toActor } from "./actor.server";
import { orgAccessDeniedMessage, sessionUserPassesOrgFilter } from "./github.server";
import { isEdgeOidc, isImpersonateMode } from "./mode.server";
import { isGithubPath, safeReturnTo } from "./paths.server";
import { SESSION_ENDED, SESSION_UNVERIFIED } from "./session-error";
import { checkSession, clearSessionCookie, type SessionData } from "./session.server";

const currentSessionStorage = new AsyncLocalStorage<SessionData | null>();

/** Session for the current request (set by authMiddleware). */
export function getRequestSession(): SessionData | null {
  return currentSessionStorage.getStore() ?? null;
}

/**
 * Root middleware: session → Actor ALS for impersonation; gate protected routes.
 * Loaders/actions stay flat — getClusterClients() reads the actor from ALS.
 */
export async function authMiddleware(
  { request }: { request: Request },
  next: () => Promise<Response>,
): Promise<Response> {
  const url = new URL(request.url);
  const edge = isEdgeOidc();
  const machine = url.pathname === "/auth/devbox-git" && request.method === "POST";
  const publicRoute = machine || (!edge && isGithubPath(url.pathname));

  const anonymous = { session: null, ended: false };
  const checked = machine
    ? anonymous
    : await checkSession(request).catch(() => anonymous);
  let { session } = checked;

  // Drop sessions that no longer pass the org allowlist (e.g. KMC_GITHUB_ORGS
  // tightened, or a legacy cookie from before the filter).
  if (!edge && session?.user && !sessionUserPassesOrgFilter(session.user)) {
    if (!publicRoute) {
      const returnTo = safeReturnTo(`${url.pathname}${url.search}`);
      throw redirect(
        `/login?error=${encodeURIComponent(orgAccessDeniedMessage())}&returnTo=${encodeURIComponent(returnTo)}`,
        { headers: { "Set-Cookie": clearSessionCookie() } },
      );
    }
    session = null;
  }

  if (isImpersonateMode() && !publicRoute && !session?.user) {
    if (edge) {
      // Keep recovery manual. Stale gateway cookies must never trigger a loop.
      const message = checked.ended ? SESSION_ENDED : SESSION_UNVERIFIED;
      const headers = new Headers({ "Cache-Control": "no-store" });
      // Return the same 401 to every data consumer, including leaf-only fetchers.
      if (url.pathname.endsWith(".data"))
        return new Response(message, { status: 401, headers });
      // Credential callbacks have no React error boundary. Never retry their URL.
      if (url.pathname.startsWith("/auth/") || url.pathname === "/dev-boxes/github") {
        headers.set("Content-Type", "text/html; charset=utf-8");
        headers.set("Referrer-Policy", "no-referrer");
        return new Response(`<p>${message}. <a href="/logout">Sign in again</a></p>`, {
          status: 401,
          headers,
        });
      }
      // Throw for document requests so React Router renders the recovery screen.
      throw new Response(message, { status: 401, headers });
    }
    const returnTo = safeReturnTo(`${url.pathname}${url.search}`);
    throw redirect(`/login?returnTo=${encodeURIComponent(returnTo)}`);
  }

  const actorForK8s = isImpersonateMode() && session?.user ? toActor(session.user) : null;

  return runWithActor(actorForK8s, () =>
    currentSessionStorage.run(session, () => next()),
  );
}
