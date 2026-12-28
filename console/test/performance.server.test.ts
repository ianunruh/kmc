import assert from "node:assert/strict";
import test from "node:test";
import { RouterContextProvider } from "react-router";
import {
  getServerPerformanceTrace,
  serverPerformanceMiddleware,
  ServerPerformanceTrace,
  timedRequest,
} from "~/performance/performance.server";

void test("Server-Timing preserves start order and escapes header descriptions", () => {
  const trace = new ServerPerformanceTrace();
  const first = trace.start("loader", "routes/vms");
  const second = trace.start("api", 'GET /foo\r\n"bar"\\');
  trace.start("api", "pending");
  second.finish(403);
  second.finish(200);
  first.finish("error");
  const header = trace.serverTimingHeader();
  assert.match(
    header,
    /^loader;dur=\d+\.\d;desc="routes\/vms \[error\]", api;dur=\d+\.\d;/,
  );
  assert.ok(header.endsWith('desc="GET /foo  \\"bar\\"\\\\ [403]"'));
});

void test("large traces retain SSR timing and report the number of omitted calls", () => {
  const trace = new ServerPerformanceTrace();
  for (let i = 0; i < 34; i++) trace.start("api", `GET /pods/${i}`).finish(200);
  trace.start("ssr", "shell").finish();
  const header = trace.serverTimingHeader();
  assert.equal(header.match(/api;dur=/g)?.length, 31);
  assert.match(header, /ssr;dur=\d+\.\d;desc="shell", omitted;desc="3 metrics"$/);

  const long = new ServerPerformanceTrace();
  for (let i = 0; i < 32; i++) long.start("api", "GET /" + "x".repeat(500)).finish(503);
  const value = long.serverTimingHeader();
  assert.ok(value.length < 4096);
  assert.match(value, /\.\.\. \[503\]"/);
  assert.match(value, /omitted;desc=/);
});

function middlewareArgs(path: string) {
  const url = new URL(path, "https://console.example");
  return {
    url,
    request: new Request(url),
    params: {},
    pattern: path,
    context: new RouterContextProvider(),
  };
}

void test("public auth endpoints do not expose internal request timings", async () => {
  const response = await serverPerformanceMiddleware(
    middlewareArgs("/auth/devbox-git"),
    async () => {
      assert.equal(getServerPerformanceTrace(), undefined);
      return new Response(null, { status: 403 });
    },
  );
  assert.equal(response.status, 403);
  assert.equal(response.headers.has("Server-Timing"), false);
});

void test("concurrent requests isolate backend timings and redact sensitive values", async () => {
  async function run(host: string) {
    const target = new URL(
      `https://user:password@${host}/api?limit=1&accessToken=hidden&key=private`,
    );
    return serverPerformanceMiddleware(middlewareArgs("/vms"), async () => {
      await Promise.resolve();
      const result = await timedRequest(
        "get",
        target,
        async () => ({ code: 201 }),
        (r) => r.code,
      );
      assert.equal(result.code, 201);
      assert.equal(target.searchParams.get("accessToken"), "hidden");
      const failure = new Error("connection details");
      await assert.rejects(
        timedRequest(
          "POST",
          "https://prom.example/query",
          () => Promise.reject(failure),
          () => 0,
        ),
        failure,
      );
      return new Response("unchanged", { status: 202 });
    });
  }

  const [a, b] = await Promise.all([run("a.example"), run("b.example")]);
  const header = a.headers.get("Server-Timing") ?? "";
  assert.equal(await a.text(), "unchanged");
  assert.equal(a.status, 202);
  assert.match(header, /^server;dur=\d+\.\d;desc="request \[202\]"/);
  assert.match(
    header,
    /GET a\.example\/api\?limit=1&accessToken=redacted&key=redacted \[201\]/,
  );
  assert.match(header, /POST prom\.example\/query \[error\]/);
  assert.doesNotMatch(header, /b\.example|password|hidden|private|connection details/);
  assert.doesNotMatch(b.headers.get("Server-Timing") ?? "", /a\.example/);
  assert.equal(getServerPerformanceTrace(), undefined);
});
