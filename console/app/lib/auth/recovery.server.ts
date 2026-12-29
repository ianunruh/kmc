import { createHash, randomBytes } from "node:crypto";
import { parseCookie } from "cookie";
import { EncryptJWT, jwtDecrypt, type JWTPayload } from "jose";
import { redirect } from "react-router";
import { publicUrl } from "./github.server";
import { getRequestSession } from "./middleware.server";
import { isEdgeOidc } from "./mode.server";
import { oidcConfig, verifyDexToken } from "./oidc.server";
import { applicationKey, setCookie } from "./session.server";

// A single cookie holds either an outstanding PKCE challenge or a recovery
// confirmation. Both need the original, independently verified edge token.
export const recoveryCookie = "__Host-kmc_recovery";
const key = () => applicationKey(getRequestSession(), "recovery/v1");
const now = () => Math.floor(Date.now() / 1000);
const random = () => randomBytes(32).toString("base64url");

async function seal(claims: JWTPayload, exp: number) {
  const value = await new EncryptJWT(claims)
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setExpirationTime(exp)
    .encrypt(key());
  return setCookie(recoveryCookie, value, exp - now());
}

async function read(request: Request) {
  const cookie = parseCookie(request.headers.get("cookie") ?? "")[recoveryCookie];
  if (!cookie) return null;
  try {
    const { payload } = await jwtDecrypt(cookie, key(), {
      keyManagementAlgorithms: ["dir"],
      contentEncryptionAlgorithms: ["A256GCM"],
      requiredClaims: ["exp"],
    });
    return payload;
  } catch {
    return null;
  }
}

export async function recoveryTime(request: Request) {
  const proof = await read(request);
  return typeof proof?.confirmed === "number" ? proof.confirmed : undefined;
}

// Dex SSO and refresh can use UserIdentity.LastLogin across browsers. Only
// accept auth_time on a fresh, nonce-bound exchange that forces interaction.
export async function confirmRecovery(request: Request) {
  const session = getRequestSession();
  if (!isEdgeOidc() || !session?.sid) return new Response(null, { status: 404 });
  const { issuer, audience } = oidcConfig();
  const client = {
    client_id: audience + "-recovery",
    redirect_uri: publicUrl() + "/auth/recovery",
  };
  const headers = new Headers({
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  });
  const params = new URL(request.url).searchParams;
  if (request.method === "POST" && request.headers.get("origin") === publicUrl()) {
    const back = (await request.formData()).get("back");
    if (
      typeof back !== "string" ||
      !/^\/vms\/[\w.-]+\/[\w.-]+\/[\w.-]+\/recovery$/.test(back)
    )
      return new Response(null, { status: 400 });
    const state = random(),
      nonce = random(),
      verifier = random();
    headers.set(
      "Set-Cookie",
      await seal({ state, nonce, verifier, back, started: now() }, now() + 300),
    );
    const query = new URLSearchParams({
      ...client,
      response_type: "code",
      scope: "openid profile email groups federated:id",
      prompt: "login consent",
      max_age: "0",
      state,
      nonce,
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    });
    return redirect(issuer + "/auth?" + query, { status: 303, headers });
  }

  const challenge = await read(request);
  const code = params.get("code");
  if (
    request.method === "GET" &&
    code &&
    !params.has("error") &&
    challenge &&
    challenge.state === params.get("state") &&
    typeof challenge.verifier === "string" &&
    typeof challenge.nonce === "string" &&
    typeof challenge.started === "number" &&
    typeof challenge.back === "string"
  ) {
    try {
      const response = await fetch(issuer + "/token", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        body: new URLSearchParams({
          ...client,
          grant_type: "authorization_code",
          code,
          code_verifier: challenge.verifier,
        }),
      });
      if (!response.ok) throw new Error("Exchange failed");
      const { id_token } = (await response.json()) as { id_token: string };
      const proof = await verifyDexToken(id_token, code);
      const time = proof.authTime;
      if (
        proof.nonce === challenge.nonce &&
        proof.sid === session.sid &&
        proof.user.githubId === session.user.githubId &&
        proof.user.email === session.user.email &&
        typeof time === "number" &&
        Number.isSafeInteger(time) &&
        time >= challenge.started &&
        time <= now() &&
        now() - time < 900
      ) {
        headers.set(
          "Set-Cookie",
          await seal({ confirmed: time }, Math.min(session.exp, proof.exp, time + 900)),
        );
        return redirect(challenge.back, { headers });
      }
    } catch {
      // Never include the code, token response or JWT errors in logs.
    }
  }
  headers.set("Set-Cookie", setCookie(recoveryCookie, "", 0));
  return new Response(
    "Identity confirmation failed. Return to VM recovery and try again.",
    { status: 403, headers },
  );
}
