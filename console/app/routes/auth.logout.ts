import { redirect } from "react-router";
import type { Route } from "./+types/auth.logout";
import { githubGrantCookieName } from "~/devboxes/github-app.server";
import { getRequestSession } from "~/lib/auth/middleware.server";
import { isEdgeOidc } from "~/lib/auth/mode.server";
import { oidcConfig } from "~/lib/auth/oidc.server";
import { recoveryCookie } from "~/lib/auth/recovery.server";
import { revoke } from "~/lib/auth/revocation.server";
import { timeZoneCookieName } from "~/lib/time";
import {
  clearOAuthStateCookie,
  clearSessionCookie,
  setCookie,
} from "~/lib/auth/session.server";

function logout() {
  const session = getRequestSession();
  if (session?.binding) revoke(session.binding, session.exp);
  const headers = new Headers({
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  });
  for (const cookie of [
    clearSessionCookie(),
    clearOAuthStateCookie(),
    setCookie(timeZoneCookieName, "", 0),
    setCookie("kmc_oauth_return", "", 0),
    setCookie(githubGrantCookieName, "", 0),
  ]) {
    headers.append("Set-Cookie", cookie);
  }
  if (!isEdgeOidc()) return redirect("/login", { headers });
  headers.append("Set-Cookie", setCookie(recoveryCookie, "", 0));

  // Envoy normally redirects straight back to /, which can silently log the
  // user back in. Consume its cookie-clearing redirect without following it,
  // then let Dex confirm sign-out without putting an id_token_hint in a URL.
  headers.set("Content-Type", "text/html; charset=utf-8");
  const dex = oidcConfig().issuer + "/logout";
  return new Response(
    `<!doctype html><title>Sign out of KMC</title>
    <p>Signing out of KMC… <a href="/logout">Clear gateway cookies</a> ·
    <a id="dex" href="${dex}">Sign out of Dex</a></p>
    <script>
      fetch("/logout", { redirect: "manual", cache: "no-store" }).then(response => {
        if (response.type === "opaqueredirect") location.replace(document.getElementById("dex").href);
      });
    </script>`,
    { headers },
  );
}

export function action({ request }: Route.ActionArgs) {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  return logout();
}

export function loader() {
  if (isEdgeOidc()) return new Response(null, { status: 405 });
  return logout();
}
