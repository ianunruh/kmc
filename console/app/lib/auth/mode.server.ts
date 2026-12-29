import type { AuthMode } from "./types";

export type { AuthMode };

export function isEdgeOidc(): boolean {
  const provider = (process.env.KMC_AUTH_PROVIDER ?? "github").trim();
  if (provider !== "github" && provider !== "edge-oidc")
    throw new Error("Invalid KMC_AUTH_PROVIDER");
  return provider === "edge-oidc";
}

export function getAuthMode(): AuthMode {
  const mode = (process.env.KMC_AUTH_MODE ?? "kubeconfig").trim().toLowerCase();
  if (mode !== "impersonate" && mode !== "kubeconfig")
    throw new Error("Invalid KMC_AUTH_MODE");
  if (isEdgeOidc() && mode !== "impersonate")
    throw new Error("edge-oidc requires KMC_AUTH_MODE=impersonate");
  return mode;
}

export function isImpersonateMode(): boolean {
  return getAuthMode() === "impersonate";
}
