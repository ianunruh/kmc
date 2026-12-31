/**
 * React Router data requests use paths like `/login.data` or `/vms/create.data`.
 * Auth and chrome need to treat those as the underlying route.
 */
export function appPathname(pathname: string): string {
  return pathname.replace(/\/_\.data$/, "/").replace(/\.data$/, "");
}

const GITHUB_PATHS = new Set([
  "/login",
  "/auth/github",
  "/auth/callback",
  "/auth/logout",
]);

export function isGithubPath(pathname: string): boolean {
  return GITHUB_PATHS.has(appPathname(pathname));
}

// Omit console chrome and performance details on credential endpoints.
// Actual access is gated by method and provider in authMiddleware.
export function isPublicPath(pathname: string): boolean {
  return isGithubPath(pathname) || pathname === "/auth/devbox-git";
}

/**
 * Safe post-login redirect target. Rejects open redirects and auth pages.
 * Strips React Router `.data` suffixes so revalidation/XHR paths like
 * `/me.data` become `/me` (otherwise login returnTo loops on data routes).
 * API resource paths are not useful post-login destinations → `/`.
 */
export function safeReturnTo(raw: string | null | undefined): string {
  if (!raw || raw.length > 512 || /[\t\r\n]/.test(raw)) return "/";
  // Keep escaped query values intact across the login and callback hops.
  const end = raw.search(/[?#]/);
  const suffix = end < 0 ? "" : raw.slice(end);
  let path: string;
  try {
    path = decodeURIComponent(end < 0 ? raw : raw.slice(0, end));
  } catch {
    return "/";
  }
  if (!path.startsWith("/") || path.startsWith("//") || /[\\\t\r\n]/.test(path))
    return "/";
  const normalized = appPathname(new URL(path, "https://console.invalid").pathname);
  const page = normalized.replace(/\/+$/, "").toLowerCase();

  if (normalized.startsWith("//") || page.startsWith("/auth/") || isPublicPath(page))
    return "/";
  if (
    page === "/api" ||
    page.startsWith("/api/") ||
    page === "/dev-boxes/github" ||
    page === "/logout"
  )
    return "/";

  return normalized + suffix;
}
