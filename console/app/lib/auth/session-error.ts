import { isRouteErrorResponse } from "react-router";
import type { unstable_RouterFetch } from "react-router/dom";

export const SESSION_ENDED = "Your session has ended";
export const SESSION_UNVERIFIED = "We couldn’t verify your session";
export type SessionMessage = typeof SESSION_ENDED | typeof SESSION_UNVERIFIED;

// React Router encodes loader redirects in the data response. An HTTP redirect
// during a refresh can instead be Envoy starting SSO before KMC gets the GET.
// Don't follow it to a cross-origin login page in a background fetch.
export const fetchRouterData: unstable_RouterFetch = async (request, context) => {
  if (context.type !== "revalidation" || request.method !== "GET") return fetch(request);
  const response = await fetch(request, { redirect: "manual" });
  return response.type === "opaqueredirect"
    ? new Response(SESSION_UNVERIFIED, { status: 401 })
    : response;
};

// Other 401s (for example, GitHub key access) have their own recovery steps.
export function sessionError(error: unknown) {
  if (!isRouteErrorResponse(error) || error.status !== 401) return;
  if (error.data === SESSION_ENDED) return SESSION_ENDED;
  if (error.data === SESSION_UNVERIFIED) return SESSION_UNVERIFIED;
}
