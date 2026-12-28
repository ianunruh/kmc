import assert from "node:assert/strict";
import test from "node:test";
import { redirect } from "react-router";
import { describeRouteError } from "~/lib/route-error";
import { vmClientAction } from "~/vms/vm-action";

function rejection(body: unknown) {
  return { status: 400, statusText: "Bad Request", internal: false, data: body };
}

void test("route errors use text and structured response messages without dumping the payload", () => {
  for (const body of [
    "Invalid cluster",
    { message: "Invalid cluster", stack: "private" },
    { error: "Invalid cluster", debug: "private" },
  ]) {
    assert.deepEqual(describeRouteError(rejection(body)), {
      title: "400 Bad Request",
      message: "Invalid cluster",
    });
  }
  for (const body of [{ debug: "private" }, "<html>private</html>"]) {
    assert.doesNotMatch(describeRouteError(rejection(body)).message, /private/);
  }
  const missing = {
    ...rejection("Virtual machine not found"),
    status: 404,
    statusText: "",
  };
  assert.equal(describeRouteError(missing).message, missing.data);
  assert.match(
    describeRouteError({ ...missing, internal: true }).message,
    /page or resource/,
  );
});

function startRequest() {
  return new Request("https://console.example/vms", {
    method: "POST",
    body: new URLSearchParams({ intent: "start", name: "atlas" }),
  });
}

void test("a rejected VM submission retains the action, status and reason", async () => {
  const request = startRequest();
  const result = await vmClientAction({
    request,
    async serverAction() {
      await request.formData();
      throw rejection("Origin mismatch");
    },
  });
  assert.ok("data" in result);
  assert.equal(result.init?.status, 400);
  assert.deepEqual(result.data, {
    ok: false,
    intent: "start",
    error: "400 Bad Request. Origin mismatch",
  });
});

void test("VM actions leave sign-in redirects to the router", async () => {
  const login = redirect("/login");
  await assert.rejects(
    vmClientAction({
      request: startRequest(),
      async serverAction() {
        throw login;
      },
    }),
    (error: unknown) => error === login,
  );
});
