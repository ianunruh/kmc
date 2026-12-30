import { isRouteErrorResponse } from "react-router";

export const SESSION_ENDED = "Your session has ended";
export const SESSION_UNVERIFIED = "We couldn’t verify your session";
export type SessionMessage = typeof SESSION_ENDED | typeof SESSION_UNVERIFIED;

// Other 401s (for example, GitHub key access) have their own recovery steps.
export function sessionError(error: unknown) {
  if (!isRouteErrorResponse(error) || error.status !== 401) return;
  if (error.data === SESSION_ENDED) return SESSION_ENDED;
  if (error.data === SESSION_UNVERIFIED) return SESSION_UNVERIFIED;
}
