import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryRouter } from "react-router";
import {
  buildDocumentPerformance,
  buildNavigationPerformance,
  clientPerformanceInstrumentation,
  formatPerformanceDuration,
  measurePageRefresh,
  pagePerformanceStore,
  recordPageCommit,
  serverPerformanceMetrics,
} from "~/performance/page-performance";

void test("initial load uses the latest milestone and reports overlapping durations separately", () => {
  const page = buildDocumentPerformance({
    hydrationStartedAtMs: 120,
    hydrationEndedAtMs: 195,
    responseStartMs: 80,
    responseEndMs: 100,
    domContentLoadedMs: 125,
    loadEventEndMs: 188,
    firstContentfulPaintMs: 115,
    largestContentfulPaintMs: 230,
    serverTiming: [{ name: "server", description: "request [200]", duration: 71.2 }],
  });
  assert.equal(page.overallMs, 230);
  assert.equal(page.headline, "Page loaded");
  assert.deepEqual(
    page.browserMetrics.map(({ name, durationMs }) => [name, durationMs]),
    [
      ["ttfb", 80],
      ["response", 20],
      ["dom-ready", 125],
      ["load", 188],
      ["fcp", 115],
      ["lcp", 230],
      ["hydration", 75],
    ],
  );
  assert.deepEqual(page.serverMetrics, [
    { name: "server", description: "request", durationMs: 71.2, status: 200 },
  ]);
});

void test("missing browser milestones and invalid measurements are skipped", () => {
  const page = buildDocumentPerformance({
    hydrationStartedAtMs: 10,
    hydrationEndedAtMs: 12,
    loadEventEndMs: 0,
    responseEndMs: 0,
    firstContentfulPaintMs: Number.NaN,
  });
  assert.equal(page.overallMs, 12);
  assert.deepEqual(
    page.browserMetrics.map((metric) => metric.name),
    ["hydration"],
  );
  assert.deepEqual(page.serverMetrics, []);
  assert.deepEqual(
    serverPerformanceMetrics([
      { name: "loader", description: "root", duration: -1 },
      { name: "api", description: "bad timing", duration: Number.NaN },
    ]),
    [],
  );
});

void test("navigation covers router work through paint, including action and loader responses", () => {
  const page = buildNavigationPerformance({
    startedAtMs: 1000,
    routerEndedAtMs: 1200,
    paintedAtMs: 1216,
    pattern: "vms/:cluster",
    resourceTimings: [
      {
        durationMs: 110,
        serverTiming: [
          { name: "action", description: "routes/vms [error]", duration: 90 },
        ],
      },
      {
        durationMs: 80,
        serverTiming: [
          { name: "loader", description: "root", duration: 65 },
          { name: "api", description: "GET cluster/readyz [503]", duration: 50 },
        ],
      },
    ],
  });
  assert.equal(page.headline, "Page updated");
  assert.equal(page.contextLabel, "Route /vms/:cluster");
  assert.equal(page.overallMs, 216);
  assert.deepEqual(
    page.browserMetrics.map(({ label, durationMs }) => [label, durationMs]),
    [
      ["Router navigation", 200],
      ["Render to next frame", 16],
      ["Route data request 1", 110],
      ["Route data request 2", 80],
    ],
  );
  assert.deepEqual(
    page.serverMetrics.map(({ description, status }) => [description, status]),
    [
      ["routes/vms", "error"],
      ["root", undefined],
      ["GET cluster/readyz", 503],
    ],
  );
});

void test("timing labels use compact units", () => {
  assert.deepEqual(
    [0.25, 36.7, 1205, 21599, -1, Infinity].map(formatPerformanceDuration),
    ["0.3 ms", "37 ms", "1.21 s", "21.6 s", "—", "—"],
  );
});

void test("a superseded refresh cannot replace the latest navigation on paint", async (t) => {
  const frames: FrameRequestCallback[] = [];
  const original = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (callback) => frames.push(callback);
  const router = createMemoryRouter([{ path: "/" }, { path: "/vms/:cluster" }], {
    instrumentations: [clientPerformanceInstrumentation],
  });
  const updates: string[] = [];
  const unsubscribe = pagePerformanceStore.subscribe(() => {
    updates.push(pagePerformanceStore.getSnapshot()!.contextLabel);
  });
  t.after(() => {
    unsubscribe();
    router.dispose();
    globalThis.requestAnimationFrame = original;
  });

  await measurePageRefresh(async () => {});
  recordPageCommit();
  await router.navigate("/vms/demo");
  recordPageCommit();
  assert.deepEqual(updates, []);
  while (frames.length) frames.shift()!(performance.now());
  assert.deepEqual(updates, ["Route /vms/:cluster"]);
  assert.equal(pagePerformanceStore.getServerSnapshot(), undefined);
});
