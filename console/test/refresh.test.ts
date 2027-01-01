import assert from "node:assert/strict";
import test from "node:test";
import { safeReturnTo } from "~/lib/auth/paths.server";
import { fetchRouterData, SESSION_UNVERIFIED } from "~/lib/auth/session-error";
import { claimSignIn, SIGN_IN_KEY } from "~/lib/auth/sign-in";
import { pageRefreshSeconds } from "~/lib/refresh";
import { vmActivitySeconds } from "~/vms/conditions";

function routes(...ids: string[]) {
  return ids.map((id) => ({ id }));
}

void test("live resource pages refresh by default, with longer intervals for fleet and topology", () => {
  assert.equal(pageRefreshSeconds(routes("routes/vms._index")), 10);
  assert.equal(
    pageRefreshSeconds(
      routes("vms-tabs", "routes/vms.$cluster.$namespace.$name.metrics"),
    ),
    10,
  );
  assert.equal(pageRefreshSeconds(routes("routes/fleet")), 30);
  assert.equal(pageRefreshSeconds(routes("routes/home")), 30);
  assert.equal(pageRefreshSeconds(routes("routes/dashboard")), 30);
  assert.equal(pageRefreshSeconds(routes("routes/topology._index")), 30);
  for (const page of [
    "login",
    "auth.callback",
    "apps",
    "me",
    "vms.create",
    "images.$cluster.$name.edit",
    "vms.$cluster.$namespace.$name.console",
    "databases.$cluster.$namespace.$name.terminal",
  ]) {
    assert.equal(pageRefreshSeconds(routes("routes/" + page)), 0, page);
  }
  for (const tab of ["access", "yaml", "recovery"]) {
    assert.equal(
      pageRefreshSeconds(
        routes("vms-tabs", "routes/vms.$cluster.$namespace.$name." + tab),
      ),
      0,
      tab,
    );
  }
});

void test("the shortest activity request wins and errors suspend all refreshes", () => {
  const vm = routes("vms-tabs", "routes/vms.$cluster.$namespace.$name._index");
  const recovery = routes("vms-tabs", "routes/vms.$cluster.$namespace.$name.recovery");
  const stable = [{ status: "Running" }, { status: "Stopped" }];
  assert.equal(vmActivitySeconds(stable), null);
  assert.equal(vmActivitySeconds([...stable, { status: "Starting" }]), 4);
  assert.equal(pageRefreshSeconds(vm, [{ seconds: 6 }, { seconds: 4 }]), 4);
  assert.equal(pageRefreshSeconds(vm, [{ seconds: 0 }, { seconds: 4 }]), 0);
  assert.equal(pageRefreshSeconds(recovery, [{ seconds: 4 }]), 4);
  assert.equal(pageRefreshSeconds(recovery), 0);
});

void test("a second sign-in waits until takeover, expiry, or successful sign-in", async () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  };
  const start = (force = false) => claimSignIn(storage, undefined, force);
  assert.equal(await start(), true);
  assert.ok(Number(values.get(SIGN_IN_KEY)) > Date.now());
  assert.equal(await start(), false);
  assert.equal(await start(true), true);
  values.set(SIGN_IN_KEY, String(Date.now() - 1));
  assert.equal(await start(), true);
  values.delete(SIGN_IN_KEY);
  assert.equal(await start(), true);
  assert.equal(await claimSignIn(undefined, undefined, false), true);
  assert.equal(
    await claimSignIn(
      {
        ...storage,
        getItem() {
          throw new Error("Storage unavailable");
        },
      },
      undefined,
      false,
    ),
    true,
  );
});

void test("reconnecting tabs return to a page, never to a data request, login or callback", () => {
  assert.equal(safeReturnTo("/vms.data?cluster=west"), "/vms?cluster=west");
  assert.equal(safeReturnTo("/_.data?q=vm"), "/?q=vm");
  assert.equal(safeReturnTo("/vms.data?q=a%26b"), "/vms?q=a%26b");
  for (const path of [
    "/login.data",
    "/vms/../login",
    "/auth/callback?code=unused",
    "/dev-boxes/github",
    "/logout",
    "//other.example",
    "/%5Cother.example",
    "/vms/..//other.example",
  ]) {
    assert.equal(safeReturnTo(path), "/", path);
  }
});

void test("background revalidation stops at a gateway redirect and leaves other failures intact", async (t) => {
  const request = new Request("https://console.example/vms.data");
  const context = {
    type: "revalidation",
    fetcherKey: null,
    navigationType: null,
  } as const;
  const gateway = Object.defineProperty(new Response(), "type", {
    value: "opaqueredirect",
  });
  const other = new Response("GitHub key access required", { status: 401 });
  let response = gateway;
  const calls = t.mock.method(globalThis, "fetch", async () => response);
  const result = await fetchRouterData(request, context);
  assert.equal(result.status, 401);
  assert.equal(await result.text(), SESSION_UNVERIFIED);
  assert.deepEqual(calls.mock.calls[0].arguments, [request, { redirect: "manual" }]);
  response = other;
  assert.equal(await fetchRouterData(request, context), other);
  const post = new Request(request, { method: "POST" });
  await fetchRouterData(post, { ...context, type: "fetcher" });
  assert.deepEqual(calls.mock.calls[2].arguments, [post]);
  assert.equal(calls.mock.callCount(), 3);
});
