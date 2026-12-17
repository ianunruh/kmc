import {
  createHash,
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  sign,
} from "node:crypto";
import { parseCookie, stringifySetCookie } from "cookie";
import { publicUrl } from "~/lib/auth/github.server";

const cookieName = "kmc_devbox_github";
const callback = () => publicUrl() + "/dev-boxes/github";

export function githubAppConfig() {
  const client = process.env.KMC_DEVBOX_GITHUB_CLIENT_ID?.trim();
  const secret = process.env.KMC_DEVBOX_GITHUB_CLIENT_SECRET?.trim();
  const pem = process.env.KMC_DEVBOX_GITHUB_PRIVATE_KEY?.trim().replaceAll("\\n", "\n");
  const slug = process.env.KMC_DEVBOX_GITHUB_SLUG?.trim();
  if (!client || !secret || !pem || !slug || !/^[a-z0-9-]+$/.test(slug)) return null;
  return { client, secret, pem, slug };
}

type BrowserGrant = { expires: number } & (
  | { token: string }
  | { state: string; verifier: string; back: string }
);
// Bind the encrypted HttpOnly cookie to this exact signed KMC session.
// Ending the KMC session makes old grants unreadable, including after login.
function sessionKey(request: Request) {
  const secret = process.env.KMC_SESSION_SECRET?.trim();
  const session = parseCookie(request.headers.get("cookie") ?? "").kmc_session;
  if (!secret || secret.length < 32 || !session) throw new Error("Sign in again");
  return createHmac("sha256", secret)
    .update("devbox-github/v1/" + session)
    .digest();
}

export function grantCookie(request: Request, grant: BrowserGrant) {
  const iv = randomBytes(12);
  const aes = createCipheriv("aes-256-gcm", sessionKey(request), iv);
  const encrypted = Buffer.concat([
    iv,
    aes.update(JSON.stringify(grant)),
    aes.final(),
    aes.getAuthTag(),
  ]);
  return stringifySetCookie({
    name: cookieName,
    value: encrypted.toString("base64url"),
    maxAge: Math.max(0, Math.floor((grant.expires - Date.now()) / 1000)),
    httpOnly: true,
    secure: publicUrl().startsWith("https://"),
    sameSite: "lax",
    path: "/",
  });
}

export function readGrant(request: Request): BrowserGrant | null {
  const cookie = parseCookie(request.headers.get("cookie") ?? "")[cookieName];
  if (!cookie) return null;
  try {
    const bytes = Buffer.from(cookie, "base64url");
    const aes = createDecipheriv(
      "aes-256-gcm",
      sessionKey(request),
      bytes.subarray(0, 12),
    );
    aes.setAuthTag(bytes.subarray(-16));
    const json = Buffer.concat([aes.update(bytes.subarray(12, -16)), aes.final()]);
    const grant = JSON.parse(json.toString("utf8")) as BrowserGrant;
    return grant.expires > Date.now() ? grant : null;
  } catch {
    return null;
  }
}

export function beginAuthorization(request: Request, client: string, back: string) {
  const state = randomBytes(32).toString("hex");
  const verifier = randomBytes(32).toString("base64url");
  const params = new URLSearchParams({
    client_id: client,
    redirect_uri: callback(),
    state,
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });
  return {
    url: "https://github.com/login/oauth/authorize?" + params,
    cookie: grantCookie(request, { state, verifier, back, expires: Date.now() + 600000 }),
  };
}

async function github<T>(token: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch("https://api.github.com" + path, {
    headers: {
      Authorization: "Bearer " + token,
      "User-Agent": "kmc-console",
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
    },
    redirect: "error",
    signal: AbortSignal.timeout(12000),
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw new Error("GitHub request failed");
  return response.json() as Promise<T>;
}

export async function finishAuthorization(request: Request, owner: number) {
  const app = githubAppConfig();
  const grant = readGrant(request);
  const params = new URL(request.url).searchParams;
  const code = params.get("code");
  if (
    !app ||
    !grant ||
    !("state" in grant) ||
    !code ||
    params.get("state") !== grant.state
  )
    throw new Error("Invalid callback");
  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(12000),
    headers: { Accept: "application/json" },
    body: new URLSearchParams({
      client_id: app.client,
      client_secret: app.secret,
      code,
      redirect_uri: callback(),
      code_verifier: grant.verifier,
    }),
  });
  if (!response.ok) throw new Error("GitHub authorization failed");
  const auth = (await response.json()) as { access_token?: string; expires_in?: number };
  const token = auth.access_token;
  if (!token || (await github<{ id: number }>(token, "/user")).id !== owner)
    throw new Error("Wrong GitHub account");
  return {
    url: grant.back,
    cookie: grantCookie(request, {
      token,
      expires: Date.now() + 1000 * Math.min(auth.expires_in ?? 28800, 28800),
    }),
  };
}

type Installation = {
  id: number;
  account: { login: string };
  permissions: { contents?: string };
};
type Repo = {
  id: number;
  full_name: string;
  permissions?: { pull?: boolean; push?: boolean };
};
async function pages<T>(token: string, path: string, field: string) {
  const all: T[] = [];
  for (let page = 1; page <= 50; page++) {
    const rows = (
      await github<Record<string, T[]>>(token, path + "?per_page=100&page=" + page)
    )[field];
    all.push(...rows);
    if (rows.length < 100) return all;
  }
  return all;
}

export async function installations(token: string) {
  return (await pages<Installation>(token, "/user/installations", "installations"))
    .filter(
      (row) =>
        row.permissions.contents === "read" || row.permissions.contents === "write",
    )
    .map((row) => ({
      id: row.id,
      name: row.account.login,
      write: row.permissions.contents === "write",
    }));
}

export async function repositories(token: string, installation: number) {
  const selected = (await installations(token)).find((row) => row.id === installation);
  if (!selected) throw new Error("No installation");
  const repos = await pages<Repo>(
    token,
    "/user/installations/" + selected.id + "/repositories",
    "repositories",
  );
  return repos
    .filter(
      (row) =>
        row.permissions?.pull === true &&
        /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(row.full_name),
    )
    .map((row) => ({
      id: row.id,
      name: row.full_name,
      write: selected.write && row.permissions?.push === true,
    }));
}

export async function checkoutGrant(
  userToken: string,
  installation: number,
  id: number,
  write: boolean,
) {
  // An installation can see more than the human. Re-check both at issuance.
  const repo = (await repositories(userToken, installation)).find((row) => row.id === id);
  const app = githubAppConfig();
  if (!app || !repo || (write && !repo.write)) throw new Error("Repository unavailable");
  return { installation, id, repo: repo.name, write };
}

export type RepoGrant = Awaited<ReturnType<typeof checkoutGrant>>;

// Recheck both the installation and the human before handing out each token.
// The browser's short-lived GitHub user token is only used to select a repo.
export async function installationToken(
  grant: RepoGrant,
  owner: { githubLogin: string; githubId?: number },
) {
  const { installation, id, repo, write } = grant;
  const app = githubAppConfig();
  if (!app || !owner.githubId) throw new Error("Missing GitHub identity");
  const now = Math.floor(Date.now() / 1000);
  const encode = (part: object) =>
    Buffer.from(JSON.stringify(part)).toString("base64url");
  const claims =
    encode({ alg: "RS256", typ: "JWT" }) +
    "." +
    encode({ iat: now - 60, exp: now + 300, iss: app.client });
  const jwt =
    claims + "." + sign("RSA-SHA256", Buffer.from(claims), app.pem).toString("base64url");
  const result = await github<{
    token: string;
    permissions: { contents?: string };
    repositories: Repo[];
  }>(jwt, "/app/installations/" + installation + "/access_tokens", {
    repository_ids: [id],
    permissions: { contents: write ? "write" : "read" },
  });
  if (
    !result.token ||
    result.repositories?.length !== 1 ||
    result.repositories[0]?.id !== id ||
    result.repositories[0].full_name !== repo ||
    result.permissions?.contents !== (write ? "write" : "read")
  ) {
    throw new Error("Unexpected GitHub installation scope");
  }
  const rights = await github<{ user?: { id: number }; permission: string }>(
    result.token,
    "/repos/" +
      repo +
      "/collaborators/" +
      encodeURIComponent(owner.githubLogin) +
      "/permission",
  );
  if (
    rights.user?.id !== owner.githubId ||
    !["admin", "write", ...(write ? [] : ["read"])].includes(rights.permission)
  )
    throw new Error("Repository permission changed");
  return result.token;
}
