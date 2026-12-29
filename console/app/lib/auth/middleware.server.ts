import { AsyncLocalStorage } from "node:async_hooks";
import { redirect } from "react-router";
import { runWithActor, toActor } from "./actor.server";
import { orgAccessDeniedMessage, sessionUserPassesOrgFilter } from "./github.server";
import { isEdgeOidc, isImpersonateMode } from "./mode.server";
import { isGithubPath, safeReturnTo } from "./paths.server";
import { clearSessionCookie, getSession, type SessionData } from "./session.server";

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

  let session: SessionData | null = null;
  try {
    if (!machine) session = await getSession(request);
  } catch {
    session = null;
  }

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
      // No automatic retry: a gateway with stale cookies or a broken policy
      // must never send the browser into an authorization loop.
      return new Response(
        'Console session unavailable. <a href="/logout">Restart sign-in</a>',
        {
          status: 401,
          headers: {
            "Cache-Control": "no-store",
            "Content-Type": "text/html; charset=utf-8",
          },
        },
      );
    }
    const returnTo = safeReturnTo(`${url.pathname}${url.search}`);
    throw redirect(`/login?returnTo=${encodeURIComponent(returnTo)}`);
  }

  const actorForK8s = isImpersonateMode() && session?.user ? toActor(session.user) : null;

  return runWithActor(actorForK8s, () =>
    currentSessionStorage.run(session, () => next()),
  );
}
