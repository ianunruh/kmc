import assert from "node:assert/strict";
import { generateKeyPairSync, createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test, { type TestContext } from "node:test";
import { CustomObjectsApi } from "@kubernetes/client-node";
import { SignJWT, decodeJwt } from "jose";
import WebSocket, { WebSocketServer } from "ws";
import { beginAuthorization, readGrant } from "~/devboxes/github-app.server";
import { getActor } from "~/lib/auth/actor.server";
import { authMiddleware, getRequestSession } from "~/lib/auth/middleware.server";
import { validateAuthConfig } from "~/lib/auth/oidc.server";
import { confirmRecovery } from "~/lib/auth/recovery.server";
import { SESSION_ENDED, SESSION_UNVERIFIED } from "~/lib/auth/session-error";
import { createSessionCookie, getSession } from "~/lib/auth/session.server";
import { getClusterClients, getSettingsClusterClients } from "~/lib/k8s/clients.server";
import { action as logout } from "~/routes/auth.logout";
import { action as git } from "~/routes/auth.devbox-git";
import { loader as psqlTerminal } from "~/routes/databases.$cluster.$namespace.$name.terminal";
import { authorizeUpgrade } from "~/vms/console-auth.server";
import { recentLogin } from "~/vms/recovery-action.server";
import { attachSshConsoleWs } from "~/vms/ssh-console-ws.server";
import { attachSerialConsoleWs } from "~/vms/serial-console-ws.server";
import { attachPsqlConsoleWs } from "~/databases/psql-console-ws.server";

const origin = "https://console.example.test";
const team = "kcloud-ops:k8s-admins";
const actor = {
  user: "oidc:dev@example.test",
  groups: ["system:authenticated", "oidc:" + team],
};
const user = {
  email: "dev@example.test",
  githubLogin: "fox",
  githubId: 123,
  name: "Fox",
  orgs: ["kcloud-ops"],
  teams: [{ org: "kcloud-ops", slug: "k8s-admins" }],
};
const key = () => generateKeyPairSync("rsa", { modulusLength: 2048 });
const first = key(),
  second = key();
const now = () => Math.floor(Date.now() / 1000);
const requestFor = (token: string, cookie = "", path = "/me") =>
  new Request(origin + path, {
    headers: { authorization: "Bearer " + token, cookie, origin },
  });

function fixture(t: TestContext) {
  const issuer = "https://" + randomUUID() + ".test";
  const env = process.env;
  process.env = {
    ...env,
    NODE_ENV: "production",
    KMC_PUBLIC_URL: origin,
    KMC_SESSION_SECRET: "x".repeat(64),
    KMC_AUTH_MODE: "impersonate",
    KMC_AUTH_PROVIDER: "edge-oidc",
    KMC_OIDC_ISSUER: issuer,
    KMC_OIDC_AUDIENCE: "kmc",
    KMC_OIDC_ALLOWED_GROUPS: team,
    KMC_GITHUB_ORGS: "legacy-ignored",
  };
  t.after(() => {
    process.env = env;
  });
  const state = {
    rotated: false,
    fetches: 0,
    active: true,
    unavailable: false,
    codeToken: "",
    verifier: "",
  };
  t.mock.method(globalThis, "fetch", async (url: URL | string, init: RequestInit) => {
    if (String(url) === issuer + "/keys") {
      state.fetches++;
      const jwk = (state.rotated ? second : first).publicKey.export({ format: "jwk" });
      return Response.json({
        keys: [{ ...jwk, kid: state.rotated ? "two" : "one", alg: "RS256" }],
      });
    }
    assert.equal(init.redirect, "error");
    assert.ok(init.body instanceof URLSearchParams);
    if (url === issuer + "/token") {
      state.verifier = init.body.get("code_verifier")!;
      return Response.json({ id_token: state.codeToken });
    }
    assert.equal(url, issuer + "/token/introspect");
    if (state.unavailable) return new Response("private Dex error", { status: 503 });
    const token = decodeJwt(init.body.get("token")!);
    return Response.json({
      active: state.active,
      client_id: token.aud,
      sub: token.sub,
      ext: { sid: token.sid },
    });
  });
  const issue = (claims: Record<string, unknown> = {}, pair = first, kid = "one") =>
    new SignJWT({
      iss: issuer,
      aud: "kmc",
      sub: "opaque-subject",
      exp: now() + 3600,
      iat: now(),
      sid: "browser",
      jti: randomUUID(),
      c_hash: createHash("sha256")
        .update("dummy")
        .digest()
        .subarray(0, 16)
        .toString("base64url"),
      email: user.email,
      email_verified: true,
      preferred_username: "fox",
      name: "Fox",
      groups: [team, team, "kcloud-ops:media-admins", "system:masters"],
      federated_claims: { connector_id: "github", user_id: "123" },
      ...claims,
    })
      .setProtectedHeader({ alg: "RS256", kid })
      .sign(pair.privateKey);
  return { issue, state };
}

void test("edge HTTP requests map only approved claims and cannot use kubeconfig fallback", async (t) => {
  const { issue } = fixture(t);
  const token = await issue({ azp: "kmc" });
  const request = requestFor(token);
  const response = await authMiddleware({ request }, async () => {
    assert.deepEqual(getRequestSession()?.user, user);
    assert.deepEqual(getActor(), actor);
    process.env.KMC_SETTINGS_CLUSTER = "unregistered";
    assert.throws(() => getClusterClients("unregistered"), /not found in/);
    assert.throws(() => getSettingsClusterClients(), /not found in/);
    return Response.json(getRequestSession()?.user);
  });
  assert.deepEqual(await response.json(), user);
  assert.equal(getActor(), null);
  assert.equal(getRequestSession(), null);
});

void test("edge rejects malformed or unauthorized identities, no unsigned headers, redirects or legacy cookie fallback", async (t) => {
  const { issue, state } = fixture(t);
  const legacy = (await createSessionCookie(user)).split(";")[0];
  for (const claims of [
    { iss: "https://other.test" },
    { aud: "gateway-sso" },
    { azp: "other" },
    { aud: ["other", "kmc"] },
    { aud: "kmc-recovery" },
    { exp: undefined },
    { exp: now() - 1, iat: now() - 60 },
    { nbf: now() + 300 },
    { sid: "" },
    { c_hash: undefined },
    { iat: now() + 300 },
    { email: undefined },
    { email_verified: false },
    { email_verified: "true" },
    { email: "a\rb@example.test" },
    { preferred_username: undefined },
    { groups: ["kcloud-ops:media-admins"] },
    { groups: team },
    { groups: [team, {}] },
    { federated_claims: undefined },
    { federated_claims: { connector_id: "gitlab", user_id: "123" } },
    ...["", "0", "01", "-2", "1e3", "1.1", "9007199254740992", 123].map((user_id) => ({
      federated_claims: { connector_id: "github", user_id },
    })),
  ])
    assert.equal(await getSession(requestFor(await issue(claims), legacy)), null);
  const wrong = await issue({}, second);
  const good = await issue();
  const hs = await new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .sign(new Uint8Array(32));
  for (const value of [
    "",
    "Basic xyz",
    "Bearer malformed",
    "Bearer " + wrong,
    "Bearer " + hs,
    "Bearer " + good + ", Bearer " + good,
  ]) {
    const request = new Request(origin + "/vms.data", {
      headers: { authorization: value, cookie: legacy, "x-forwarded-email": user.email },
    });
    const res = await authMiddleware({ request }, async () =>
      assert.fail("authenticated"),
    );
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("location"), null);
    assert.ok(!(await res.text()).includes(good));
  }
  state.active = false;
  assert.equal(await getSession(requestFor(good)), null);
});

void test("edge session prompts distinguish ended sessions from failed verification", async (t) => {
  const { issue, state } = fixture(t);
  const token = await issue();
  const expired = await issue({ exp: now() - 1, iat: now() - 60 });
  const blocked = async () => assert.fail("protected route reached");
  async function check(bearer: string, message: string) {
    const document = requestFor(bearer, "", "/vms?cluster=west");
    // Document errors go through the root boundary. Data requests return the
    // same message directly, including for an action or a single fetcher.
    await assert.rejects(
      authMiddleware({ request: document }, blocked),
      (error) =>
        error instanceof Response &&
        error.status === 401 &&
        !error.headers.has("Location"),
    );
    for (const method of ["GET", "POST"]) {
      const request = new Request(origin + "/vms.data?cluster=west", {
        method,
        headers: document.headers,
      });
      const response = await authMiddleware({ request }, blocked);
      assert.equal(response.status, 401);
      assert.equal(response.headers.get("Cache-Control"), "no-store");
      assert.equal(response.headers.get("Location"), null);
      assert.equal(await response.text(), message);
    }
  }
  await check(expired, SESSION_ENDED);
  state.active = false;
  await check(token, SESSION_ENDED);
  state.unavailable = true;
  await check(token, SESSION_UNVERIFIED);
  await check("malformed", SESSION_UNVERIFIED);
});

void test("credential callbacks offer manual sign-in without replaying their query", async (t) => {
  fixture(t);
  for (const path of ["/auth/recovery", "/dev-boxes/github"]) {
    const request = new Request(origin + path + "?code=private&state=private");
    const response = await authMiddleware({ request }, async () => assert.fail());
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("Referrer-Policy"), "no-referrer");
    const html = await response.text();
    assert.match(html, /href="\/logout">Sign in again/);
    assert.doesNotMatch(html, /private|Try again/);
  }
});

void test("JWKS are cached and a new Dex kid reloads keys after the bounded cooldown", async (t) => {
  const { issue, state } = fixture(t);
  const clock = Date.now();
  const old = requestFor(await issue());
  assert.ok(await getSession(old));
  assert.ok(await getSession(old));
  assert.equal(state.fetches, 1);
  state.rotated = true;
  const rotated = requestFor(await issue({}, second, "two"));
  t.mock.method(Date, "now", () => clock + 6000);
  assert.ok(await getSession(rotated));
  assert.equal(state.fetches, 2);
  assert.equal(await getSession(old), null);
});

void test("reject incomplete production or mixed-mode configuration", (t) => {
  fixture(t);
  validateAuthConfig();
  for (const [name, value] of Object.entries({
    KMC_AUTH_MODE: "kubeconfig",
    KMC_AUTH_PROVIDER: "unknown",
    KMC_PUBLIC_URL: "http://localhost",
    KMC_OIDC_ISSUER: "https://attacker.test@trusted.test",
    KMC_OIDC_AUDIENCE: "",
    KMC_OIDC_ALLOWED_GROUPS: "*",
    KMC_SESSION_SECRET: "short",
    KMC_GROUPS_PREFIX: "system:",
  })) {
    const before = process.env[name];
    process.env[name] = value;
    assert.throws(validateAuthConfig);
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  }
  delete process.env.KMC_AUTH_PROVIDER;
  assert.throws(validateAuthConfig);
});

void test("GitHub OAuth sessions and anonymous kubeconfig development remain available", async (t) => {
  fixture(t);
  process.env.NODE_ENV = "development";
  delete process.env.KMC_AUTH_PROVIDER;
  delete process.env.KMC_AUTH_MODE;
  delete process.env.KMC_GITHUB_ORGS;
  const request = new Request(origin + "/vms");
  await authMiddleware({ request }, async () => {
    assert.equal(getActor(), null);
    return new Response();
  });
  process.env.KMC_AUTH_MODE = "impersonate";
  await assert.rejects(
    authMiddleware({ request }, async () => assert.fail()),
    (err: Response) => err.headers.get("location") === "/login?returnTo=%2Fvms",
  );
  const cookie = (await createSessionCookie(user)).split(";")[0];
  const signed = requestFor("", cookie);
  await authMiddleware({ request: signed }, async () => {
    assert.deepEqual(getActor(), actor);
    assert.deepEqual(await recentLogin(signed), user);
    return new Response();
  });
});

void test("only the exact machine POST reaches the Git broker without a browser identity", async (t) => {
  fixture(t);
  for (const [method, path] of [
    ["GET", "/auth/devbox-git"],
    ["POST", "/auth/devbox-git/"],
    ["POST", "/auth/devbox-git.data"],
    ["GET", "/auth/callback"],
    ["GET", "/auth/github"],
    ["GET", "/auth/other"],
  ]) {
    const result = await authMiddleware(
      { request: new Request(origin + path, { method }) },
      async () => assert.fail(),
    );
    assert.equal(result.status, 401);
  }
  for (const cookie of [undefined, "kmc_session=test"]) {
    const request = new Request(origin + "/auth/devbox-git", {
      method: "POST",
      headers: { authorization: "KMC invalid", ...(cookie ? { cookie } : {}) },
    });
    const response = await authMiddleware({ request }, async () => {
      assert.equal(getRequestSession(), null);
      return git({ request } as Parameters<typeof git>[0]);
    });
    assert.equal(response.status, 403);
  }
});

void test("all terminal handlers require the exact browser origin and bearer before Kubernetes authorization", async (t) => {
  const { issue } = fixture(t);
  delete process.env.KMC_PSQL_TERMINAL_ENABLED;
  const dir = mkdtempSync(join(tmpdir(), "kmc-edge-"));
  const config = join(dir, "clusters.yaml");
  writeFileSync(
    config,
    JSON.stringify({
      clusters: [{ id: "c", apiServer: "https://cluster.invalid", token: "test" }],
    }),
  );
  process.env.KMC_CLUSTERS_CONFIG = config;
  const reads: unknown[] = [];
  t.mock.method(CustomObjectsApi.prototype, "getNamespacedCustomObject", () => {
    reads.push(getActor());
    throw new Error("Forbidden");
  });
  const server = createServer();
  attachSshConsoleWs(server);
  attachSerialConsoleWs(server);
  attachPsqlConsoleWs(server);
  server.listen(0, "127.0.0.1");
  t.after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const authorization = "Bearer " + (await issue());
  const cookie = (await createSessionCookie(user)).split(";")[0];
  const psqlPath = "/api/databases/c/ns/d/psql";
  for (const path of ["/api/vms/c/ns/v/ssh", "/api/vms/c/ns/v/serial", psqlPath]) {
    const attempt = (headers: Record<string, string>) =>
      new Promise<number>((resolve, reject) => {
        const ws = new WebSocket("ws://127.0.0.1:" + address.port + path, {
          headers,
          handshakeTimeout: 3000,
        });
        ws.on("unexpected-response", (_, response) => {
          response.resume();
          resolve(response.statusCode!);
        });
        ws.on("error", reject);
        ws.on("open", () => {
          ws.terminate();
          reject(new Error("Unexpected access"));
        });
      });
    const before = reads.length;
    if (path === psqlPath) {
      const params = { cluster: "c", namespace: "ns", name: "d" };
      await assert.rejects(
        psqlTerminal({ params } as Parameters<typeof psqlTerminal>[0]),
        (error: unknown) => error instanceof Response && error.status === 404,
      );
      assert.equal(await attempt({ authorization, origin }), 404);
      assert.equal(reads.length, before);
      process.env.KMC_PSQL_TERMINAL_ENABLED = "true";
    }
    assert.equal(await attempt({ origin, cookie }), 401);
    assert.equal(await attempt({ authorization }), 403);
    assert.equal(await attempt({ authorization, origin: origin + ".evil" }), 403);
    assert.equal(await attempt({ authorization, origin: origin + "/" }), 403);
    assert.equal(reads.length, before);
    assert.equal(await attempt({ authorization, origin }), 403);
    assert.equal(reads.length, before + 1);
    assert.deepEqual(reads.at(-1), actor);
  }
});

async function connect(token: string) {
  const socket = new PassThrough();
  const result = await authorizeUpgrade(
    { headers: { authorization: "Bearer " + token, origin } } as IncomingMessage,
    socket,
  );
  assert.ok(result.ok);
  assert.equal(result.githubId, user.githubId);
  assert.deepEqual(result.actor, actor);
  return socket;
}

void test("logout closes an established terminal with a policy violation frame", async (t) => {
  const { issue } = fixture(t);
  const token = await issue();
  const wss = new WebSocketServer({ noServer: true });
  const server = createServer();
  server.on("upgrade", (req, socket, head) => {
    void authorizeUpgrade(req, socket).then((auth) => {
      if (!auth.ok) return socket.destroy();
      wss.handleUpgrade(req, socket, head, (ws) => auth.connected?.(ws));
    });
  });
  server.listen(0, "127.0.0.1");
  t.after(() => {
    for (const client of wss.clients) client.terminate();
    wss.close();
    server.close();
  });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const ws = new WebSocket("ws://127.0.0.1:" + address.port, {
    headers: { origin, authorization: "Bearer " + token },
    handshakeTimeout: 3000,
  });
  await once(ws, "open");
  const closed = once(ws, "close", { signal: AbortSignal.timeout(3000) });
  const request = new Request(origin + "/auth/logout", {
    method: "POST",
    headers: requestFor(token).headers,
  });
  await authMiddleware({ request }, async () =>
    logout({ request } as Parameters<typeof logout>[0]),
  );
  assert.equal((await closed)[0], 1008);
});

void test("logout cancels pending upgrades, rejects replay and clears session-bound app grants", async (t) => {
  const { issue } = fixture(t);
  const token = await issue();
  const socket = await connect(token);
  const request = requestFor(token);
  let cookie = "";
  await authMiddleware({ request }, async () => {
    const grant = beginAuthorization("client", "/vms/c/ns/v");
    cookie = grant.cookie.split(";")[0];
    assert.ok(readGrant(requestFor(token, cookie)));
    return new Response();
  });
  const other = requestFor(await issue(), cookie);
  await authMiddleware({ request: other }, async () => {
    assert.equal(readGrant(other), null);
    return new Response();
  });
  const post = new Request(origin + "/auth/logout", {
    method: "POST",
    headers: request.headers,
  });
  const response = await authMiddleware({ request: post }, async () =>
    logout({ request: post } as Parameters<typeof logout>[0]),
  );
  assert.equal(socket.destroyed, true);
  assert.equal(await getSession(request), null);
  assert.ok(await getSession(other));
  assert.match(await response.text(), /fetch\("\/logout"/);
  const cleared = response.headers.getSetCookie();
  for (const name of [
    "kmc_devbox_github",
    "kmc_session",
    "kmc_timezone",
    "__Host-kmc_recovery",
  ])
    assert.ok(cleared.some((c) => c.startsWith(name + "=") && c.includes("Max-Age=0")));
});

void test("terminal lifetime ends on token expiration, maximum duration or Dex revocation", async (t) => {
  const { issue, state } = fixture(t);
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.now() });
  const early = await connect(await issue({ exp: now() + 3 }));
  const long = await connect(await issue());
  t.mock.timers.tick(3100);
  assert.ok(early.destroyed);
  assert.ok(!long.destroyed);
  state.active = false;
  const closed = once(long, "close", { signal: AbortSignal.timeout(3000) });
  t.mock.timers.tick(60_000);
  await closed;
  assert.ok(long.destroyed);
  state.active = true;
  const capped = await connect(await issue());
  t.mock.timers.tick(30 * 60_000);
  assert.ok(capped.destroyed);
});

void test("recovery needs a fresh, interactive Dex exchange for the same browser and account", async (t) => {
  const { issue, state } = fixture(t);
  const token = await issue({ auth_time: now() });
  const back = "/vms/c/ns/v/recovery";
  const headers = requestFor(token).headers;
  const start = new Request(origin + "/auth/recovery", {
    headers,
    method: "POST",
    body: new URLSearchParams({ back }),
  });
  const initial = await authMiddleware({ request: start }, async () => {
    assert.equal(await recentLogin(start), undefined);
    return confirmRecovery(start);
  });
  const query = new URL(initial.headers.get("Location")!).searchParams;
  assert.equal(query.get("prompt"), "login consent");
  assert.equal(query.get("client_id"), "kmc-recovery");
  const cookie = initial.headers.getSetCookie()[0].split(";")[0];
  const url = "/auth/recovery?code=dummy&state=" + query.get("state");
  const callback = async (claims: Record<string, unknown>, path = url) => {
    state.codeToken = await issue({
      aud: "kmc-recovery",
      nonce: query.get("nonce"),
      ...claims,
    });
    const request = requestFor(token, cookie, path);
    return authMiddleware({ request }, () => confirmRecovery(request));
  };
  for (const claims of [
    {},
    { auth_time: now() - 901 },
    { auth_time: now() + 100 },
    { auth_time: now(), nonce: "wrong" },
    { auth_time: now(), c_hash: "z".repeat(22) },
    { auth_time: now(), sid: "other" },
    { auth_time: now(), aud: "kmc" },
    { auth_time: now(), federated_claims: { connector_id: "github", user_id: "789" } },
  ])
    assert.equal((await callback(claims)).status, 403);
  assert.equal((await callback({ auth_time: now() }, url + "bad")).status, 403);
  const ready = await callback({ auth_time: now() });
  assert.equal(ready.headers.get("Location"), back);
  assert.equal(
    createHash("sha256").update(state.verifier).digest("base64url"),
    query.get("code_challenge"),
  );
  const proof = ready.headers.getSetCookie()[0].split(";")[0];
  const fresh = async (token: string) => {
    const request = requestFor(token, proof);
    return authMiddleware({ request }, async () =>
      Response.json(Boolean(await recentLogin(request))),
    ).then((r) => r.json());
  };
  assert.equal(await fresh(token), true);
  assert.equal(await fresh(await issue()), false);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 901000 });
  assert.equal(await fresh(token), false);
});
