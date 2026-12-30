import { createHash } from "node:crypto";
import { createRemoteJWKSet, errors, jwtVerify } from "jose";
import { isEdgeOidc, isImpersonateMode } from "./mode.server";
import { revoked } from "./revocation.server";
import type { SessionUser } from "./types";

function httpsOrigin(name: string) {
  const value = process.env[name]?.replace(/\/$/, "");
  const url = value && URL.parse(value);
  if (!url || url.protocol !== "https:" || url.origin !== value)
    throw new Error(`${name} must be an HTTPS origin`);
  return value;
}

export function oidcConfig() {
  const issuer = httpsOrigin("KMC_OIDC_ISSUER");
  const audience = process.env.KMC_OIDC_AUDIENCE?.trim();
  if (!audience || !/^[\w.-]+$/.test(audience))
    throw new Error("Invalid KMC_OIDC_AUDIENCE");
  const groups = (process.env.KMC_OIDC_ALLOWED_GROUPS ?? "")
    .split(",")
    .map((g) => g.trim());
  if (groups.some((g) => !/^[a-z0-9][a-z0-9-]*:[a-z0-9][a-z0-9_-]*$/.test(g)))
    throw new Error("KMC_OIDC_ALLOWED_GROUPS requires explicit org:team slugs");
  return { issuer, audience, groups: new Set(groups) };
}

export function validateAuthConfig() {
  const edge = isEdgeOidc();
  const production = process.env.NODE_ENV === "production";
  if (!isImpersonateMode()) {
    if (production) throw new Error("Production requires KMC_AUTH_MODE=impersonate");
    return;
  }
  if (edge || production) {
    httpsOrigin("KMC_PUBLIC_URL");
    if ((process.env.KMC_SESSION_SECRET?.trim().length ?? 0) < 32)
      throw new Error("KMC_SESSION_SECRET must be set (≥32 chars)");
  }
  if (edge) {
    oidcConfig();
    for (const prefix of [
      process.env.KMC_USERNAME_PREFIX,
      process.env.KMC_GROUPS_PREFIX,
    ]) {
      if (prefix !== undefined && !/^(?!system:)[a-zA-Z0-9._-]+:$/.test(prefix))
        throw new Error("Unsafe impersonation prefix");
    }
  } else if (production) {
    if (Object.keys(process.env).some((k) => k.startsWith("KMC_OIDC_")))
      throw new Error("OIDC settings require KMC_AUTH_PROVIDER=edge-oidc");
    if (
      !process.env.KMC_GITHUB_CLIENT_ID?.trim() ||
      !process.env.KMC_GITHUB_CLIENT_SECRET?.trim() ||
      !process.env.KMC_GITHUB_ORGS?.split(",").some((org) => org.trim())
    )
      throw new Error(
        "Production GitHub OAuth requires client credentials and an organization allowlist",
      );
  }
}

let jwks: { issuer: string; keys: ReturnType<typeof createRemoteJWKSet> } | undefined;

class SessionEnded extends Error {}

// The configured Dex issuer is the only source of signing keys and session state.
// Never follow token-supplied URLs or redirects with credentials.
export async function verifyDexToken(token: string, recoveryCode?: string) {
  const config = oidcConfig();
  const { issuer, groups } = config;
  const audience = recoveryCode ? config.audience + "-recovery" : config.audience;
  if (jwks?.issuer !== issuer) {
    jwks = {
      issuer,
      keys: createRemoteJWKSet(new URL(issuer + "/keys"), {
        timeoutDuration: 4000,
        cooldownDuration: 5000,
        cacheMaxAge: 300000,
      }),
    };
  }
  const { payload: p } = await jwtVerify(token, jwks.keys, {
    algorithms: ["RS256"],
    issuer,
    audience,
    requiredClaims: ["sub", "iat", "exp", "sid"],
  });
  // Dex signs access tokens with the same key and claims. Only the ID
  // token from the code exchange carries c_hash (no offline grant in KMC).
  if (typeof p.c_hash !== "string" || !/^[\w-]{22}$/.test(p.c_hash))
    throw new Error("Expected a Dex authorization-code ID token");
  if (
    recoveryCode &&
    p.c_hash !==
      createHash("sha256")
        .update(recoveryCode)
        .digest()
        .subarray(0, 16)
        .toString("base64url")
  )
    throw new Error("Incorrect code binding");
  const id = p.federated_claims as
    | { connector_id?: unknown; user_id?: unknown }
    | undefined;
  const githubId = Number(id?.user_id);
  if (
    (Array.isArray(p.aud) && p.aud.length !== 1) ||
    (p.azp !== undefined && p.azp !== audience) ||
    typeof p.sub !== "string" ||
    !p.sub ||
    typeof p.sid !== "string" ||
    !p.sid ||
    typeof p.exp !== "number" ||
    !Number.isSafeInteger(p.exp) ||
    typeof p.iat !== "number" ||
    !Number.isSafeInteger(p.iat) ||
    p.iat > Math.floor(Date.now() / 1000) ||
    p.iat >= p.exp ||
    p.email_verified !== true ||
    typeof p.email !== "string" ||
    !/^[^@\s]+@[^@\s]+$/.test(p.email) ||
    /[^ -~]/.test(p.email) ||
    typeof p.preferred_username !== "string" ||
    !/^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i.test(p.preferred_username) ||
    id?.connector_id !== "github" ||
    typeof id.user_id !== "string" ||
    !/^[1-9]\d*$/.test(id.user_id) ||
    !Number.isSafeInteger(githubId) ||
    !Array.isArray(p.groups) ||
    !p.groups.every((g) => typeof g === "string")
  )
    throw new Error("Invalid Dex identity");

  const membership = new Set(p.groups);
  const teams = [...groups]
    .filter((group) => membership.has(group))
    .map((group) => {
      const [org, slug] = group.split(":");
      return { org, slug };
    });
  if (!teams.length) throw new Error("Missing required team");
  const user: SessionUser = {
    githubId,
    githubLogin: p.preferred_username,
    email: p.email,
    name: typeof p.name === "string" ? p.name : undefined,
    teams,
    orgs: [...new Set(teams.map((team) => team.org))],
  };
  const binding = createHash("sha256")
    .update(token.slice(0, token.lastIndexOf(".")))
    .digest("base64url");
  // Dex 2.46 checks sid at introspection for refreshTokenLifetime=session.
  // A valid signature alone could otherwise survive sign-out for a full day.
  const response = await fetch(issuer + "/token/introspect", {
    method: "POST",
    body: new URLSearchParams({ token }),
    redirect: "error",
    signal: AbortSignal.timeout(4000),
  });
  if (!response.ok) throw new Error("Dex unavailable");
  const status = (await response.json()) as {
    active?: boolean;
    client_id?: string;
    sub?: string;
    ext?: { sid?: string };
  };
  if (status.active === false || p.exp * 1000 <= Date.now()) throw new SessionEnded();
  if (
    status.active !== true ||
    status.client_id !== audience ||
    status.sub !== p.sub ||
    status.ext?.sid !== p.sid
  )
    throw new Error("Invalid Dex session response");
  return {
    user,
    exp: p.exp,
    binding,
    sid: p.sid,
    authTime: p.auth_time,
    nonce: p.nonce,
  };
}

export async function edgeSession(request: Request) {
  const match = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(
    request.headers.get("authorization") ?? "",
  );
  if (!match) return { session: null, ended: false };
  try {
    const { user, exp, binding, sid } = await verifyDexToken(match[1]);
    if (revoked(binding)) return { session: null, ended: true };
    return { session: { user, exp, binding, sid }, ended: false };
  } catch (error) {
    // jose errors can carry the decoded payload. Never log or return them.
    return {
      session: null,
      ended: error instanceof errors.JWTExpired || error instanceof SessionEnded,
    };
  }
}
