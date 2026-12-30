import assert from "node:assert/strict";
import test from "node:test";
import { MantineProvider } from "@mantine/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, redirect } from "react-router";
import { SESSION_ENDED, SESSION_UNVERIFIED } from "~/lib/auth/session-error";
import { describeRouteError } from "~/lib/route-error";
import { RouteError } from "~/ui/route-error";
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

void test("only a failed console session offers gateway sign-in, with retry for uncertain failures", () => {
  function render(message: string) {
    const error = { ...rejection(message), status: 401 };
    return renderToStaticMarkup(
      createElement(
        MantineProvider,
        null,
        createElement(
          MemoryRouter,
          { initialEntries: ["/vms?cluster=west"] },
          createElement(RouteError, { error }),
        ),
      ),
    );
  }
  const ended = render(SESSION_ENDED);
  assert.match(ended, /Your session has ended/);
  assert.match(ended, /href="\/logout"/);
  assert.doesNotMatch(ended, /Try again|401 Bad Request|Reload page/);
  const unverified = render(SESSION_UNVERIFIED);
  assert.match(unverified, /Try again/);
  assert.match(unverified, /href="\/vms\?cluster=west"/);
  assert.match(unverified, /href="\/logout"/);
  assert.doesNotMatch(render("GitHub key access required"), /href="\/logout"/);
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

void test("VM actions leave sign-in redirects and session prompts to the router", async () => {
  for (const login of [
    redirect("/login"),
    { ...rejection(SESSION_ENDED), status: 401 },
  ]) {
    await assert.rejects(
      vmClientAction({
        request: startRequest(),
        async serverAction() {
          throw login;
        },
      }),
      (error: unknown) => error === login,
    );
  }
});
