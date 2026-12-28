import type { ClientInstrumentation } from "react-router";

type ServerTimingSource = Pick<
  PerformanceServerTiming,
  "name" | "description" | "duration"
>;

export type ServerPerformanceMetric = {
  name: string;
  description: string;
  durationMs: number;
  status?: number | "error";
};

export type BrowserPerformanceMetric = {
  name: string;
  label: string;
  durationMs: number;
};

type PagePerformanceSnapshot = {
  kind: "document" | "navigation";
  headline: string;
  contextLabel: string;
  overallMs: number;
  browserMetrics: BrowserPerformanceMetric[];
  serverMetrics: ServerPerformanceMetric[];
};

type DocumentPerformanceInput = {
  hydrationStartedAtMs: number;
  hydrationEndedAtMs: number;
  responseStartMs?: number;
  responseEndMs?: number;
  domContentLoadedMs?: number;
  loadEventEndMs?: number;
  firstContentfulPaintMs?: number;
  largestContentfulPaintMs?: number;
  serverTiming?: readonly ServerTimingSource[];
};

type UpdateKind = "router" | "refresh" | "history";

type NavigationPerformanceInput = {
  kind?: UpdateKind;
  startedAtMs: number;
  routerEndedAtMs: number;
  paintedAtMs: number;
  pattern?: string;
  resourceTimings?: readonly {
    durationMs: number;
    serverTiming?: readonly ServerTimingSource[];
  }[];
};

export function formatPerformanceDuration(ms: number) {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 10) return `${ms.toFixed(1)} ms`;
  if (ms < 1_000) return `${Math.round(ms)} ms`;
  return `${(ms / 1_000).toFixed(ms < 10_000 ? 2 : 1)} s`;
}

export function serverPerformanceMetrics(
  sources: readonly ServerTimingSource[] = [],
): ServerPerformanceMetric[] {
  return sources
    .filter(({ duration }) => Number.isFinite(duration) && duration >= 0)
    .map(({ name, description, duration }) => {
      const suffix = / \[(error|\d{3})\]$/.exec(description);
      const status = suffix?.[1];
      return {
        name,
        description: suffix ? description.slice(0, suffix.index) : description,
        durationMs: duration,
        status: status === "error" ? "error" : status ? Number(status) : undefined,
      };
    });
}

function addMetric(
  metrics: BrowserPerformanceMetric[],
  name: string,
  label: string,
  durationMs?: number,
) {
  if (durationMs !== undefined && Number.isFinite(durationMs) && durationMs >= 0) {
    metrics.push({ name, label, durationMs });
  }
}

// Navigation Timing reports zero until a milestone has occurred.
function milestone(value?: number) {
  return value && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function buildDocumentPerformance(
  input: DocumentPerformanceInput,
): PagePerformanceSnapshot {
  const browserMetrics: BrowserPerformanceMetric[] = [];
  const start = milestone(input.responseStartMs);
  const end = milestone(input.responseEndMs);
  const dom = milestone(input.domContentLoadedMs);
  const load = milestone(input.loadEventEndMs);
  const fcp = milestone(input.firstContentfulPaintMs);
  const lcp = milestone(input.largestContentfulPaintMs);

  addMetric(browserMetrics, "ttfb", "Time to first byte", start);
  if (start && end)
    addMetric(browserMetrics, "response", "Response transfer", end - start);
  addMetric(browserMetrics, "dom-ready", "DOM content loaded", dom);
  addMetric(browserMetrics, "load", "Window load", load);
  addMetric(browserMetrics, "fcp", "First contentful paint", fcp);
  addMetric(browserMetrics, "lcp", "Largest contentful paint", lcp);
  addMetric(
    browserMetrics,
    "hydration",
    "React hydration",
    input.hydrationEndedAtMs - input.hydrationStartedAtMs,
  );

  return {
    kind: "document",
    headline: "Page loaded",
    contextLabel: "Initial SSR load",
    overallMs: Math.max(
      input.hydrationEndedAtMs,
      end ?? 0,
      dom ?? 0,
      load ?? 0,
      fcp ?? 0,
      lcp ?? 0,
    ),
    browserMetrics,
    serverMetrics: serverPerformanceMetrics(input.serverTiming),
  };
}

export function buildNavigationPerformance(
  input: NavigationPerformanceInput,
): PagePerformanceSnapshot {
  const browserMetrics: BrowserPerformanceMetric[] = [];
  const resources = input.resourceTimings ?? [];
  addMetric(
    browserMetrics,
    "router",
    input.kind === "refresh" ? "Loader revalidation" : "Router navigation",
    input.routerEndedAtMs - input.startedAtMs,
  );
  addMetric(
    browserMetrics,
    "render",
    "Render to next frame",
    input.paintedAtMs - input.routerEndedAtMs,
  );
  for (const [index, resource] of resources.entries()) {
    const label =
      resources.length === 1 ? "Route data request" : `Route data request ${index + 1}`;
    addMetric(browserMetrics, "route-data", label, resource.durationMs);
  }

  const contexts = {
    router: "Client navigation",
    refresh: "Page refresh",
    history: "History navigation",
  };
  return {
    kind: "navigation",
    headline: "Page updated",
    contextLabel: input.pattern
      ? `Route /${input.pattern.replace(/^\//, "")}`
      : contexts[input.kind ?? "router"],
    overallMs: Math.max(0, input.paintedAtMs - input.startedAtMs),
    browserMetrics,
    serverMetrics: resources.flatMap(({ serverTiming }) =>
      serverPerformanceMetrics(serverTiming),
    ),
  };
}

let snapshot: PagePerformanceSnapshot | undefined;
const listeners = new Set<() => void>();

export const pagePerformanceStore = {
  getSnapshot: () => snapshot,
  getServerSnapshot: () => undefined,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

function publish(value: PagePerformanceSnapshot) {
  snapshot = value;
  for (const listener of listeners) listener();
}

let hydrationStart: number | undefined;
let hydrationEnd: number | undefined;
let largestPaint: number | undefined;
let paintObserver: PerformanceObserver | undefined;

export function initializeClientPerformance() {
  if (typeof window === "undefined" || hydrationStart !== undefined) return;
  hydrationStart = performance.now();
  // History traversal bypasses router.navigate. Its end is the next location commit.
  window.addEventListener("popstate", () => beginUpdate("history"));
  if (
    typeof PerformanceObserver !== "undefined" &&
    PerformanceObserver.supportedEntryTypes?.includes("largest-contentful-paint")
  ) {
    paintObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        largestPaint = Math.max(largestPaint ?? 0, entry.startTime);
      }
      if (snapshot?.kind === "document") publishDocument();
    });
    paintObserver.observe({ type: "largest-contentful-paint", buffered: true });
  }
}

function publishDocument() {
  if (
    hydrationStart === undefined ||
    hydrationEnd === undefined ||
    active ||
    snapshot?.kind === "navigation"
  )
    return;
  const timing = performance.getEntriesByType("navigation")[0] as
    | PerformanceNavigationTiming
    | undefined;
  publish(
    buildDocumentPerformance({
      hydrationStartedAtMs: hydrationStart,
      hydrationEndedAtMs: hydrationEnd,
      responseStartMs: timing?.responseStart,
      responseEndMs: timing?.responseEnd,
      domContentLoadedMs: timing?.domContentLoadedEventEnd,
      loadEventEndMs: timing?.loadEventEnd,
      firstContentfulPaintMs: performance.getEntriesByName(
        "first-contentful-paint",
        "paint",
      )[0]?.startTime,
      largestContentfulPaintMs: largestPaint,
      serverTiming: timing?.serverTiming,
    }),
  );
}

type ActiveUpdate = {
  kind: UpdateKind;
  startedAtMs: number;
  routerEndedAtMs?: number;
  pattern?: string;
  resources: PerformanceEntry[];
  observer?: PerformanceObserver;
};

let active: ActiveUpdate | undefined;

function beginUpdate(kind: UpdateKind) {
  paintObserver?.disconnect();
  active?.observer?.disconnect();
  const update: ActiveUpdate = { kind, startedAtMs: performance.now(), resources: [] };
  // Auto-refresh can fill the browser's resource buffer in a long-lived tab.
  if (
    typeof PerformanceObserver !== "undefined" &&
    PerformanceObserver.supportedEntryTypes?.includes("resource")
  ) {
    update.observer = new PerformanceObserver((list) => {
      update.resources.push(...list.getEntries());
    });
    update.observer.observe({ type: "resource" });
  }
  active = update;
  return update;
}

function finishAfterPaint(update: ActiveUpdate) {
  requestAnimationFrame(() => {
    // A superseded navigation can resolve after its replacement has started.
    if (active !== update || update.routerEndedAtMs === undefined) return;
    const paintedAtMs = performance.now();
    const resources = update.observer
      ? update.resources.concat(update.observer.takeRecords())
      : performance.getEntriesByType("resource");
    update.observer?.disconnect();
    const resourceTimings = (resources as PerformanceResourceTiming[])
      .filter((entry) => {
        if (entry.startTime < update.startedAtMs || entry.startTime > paintedAtMs)
          return false;
        if (!entry.name.startsWith(window.location.origin + "/")) return false;
        const { pathname } = new URL(entry.name);
        return pathname.endsWith(".data") && !pathname.startsWith("/api/");
      })
      .map(({ duration, serverTiming }) => ({ durationMs: duration, serverTiming }));
    active = undefined;
    publish(
      buildNavigationPerformance({
        kind: update.kind,
        startedAtMs: update.startedAtMs,
        routerEndedAtMs: update.routerEndedAtMs,
        paintedAtMs,
        pattern: update.pattern,
        resourceTimings,
      }),
    );
  });
}

export function recordPageCommit() {
  if (active) {
    if (active.kind === "history") active.routerEndedAtMs = performance.now();
    finishAfterPaint(active);
  } else if (hydrationEnd === undefined && !snapshot) {
    hydrationEnd = performance.now();
    requestAnimationFrame(publishDocument);
    if (document.readyState !== "complete") {
      window.addEventListener("load", () => requestAnimationFrame(publishDocument), {
        once: true,
      });
    }
  }
}

async function measureUpdate(
  kind: "router" | "refresh",
  call: () => Promise<{ meta?: { pattern: string } } | void>,
) {
  const update = beginUpdate(kind);
  const result = await call();
  if (active !== update) return;
  update.routerEndedAtMs = performance.now();
  update.pattern = result?.meta?.pattern;
  // A transition can settle without a new location or loader data commit.
  requestAnimationFrame(() => {
    if (active === update) finishAfterPaint(update);
  });
}

export function measurePageRefresh(revalidate: () => Promise<void>) {
  return measureUpdate("refresh", revalidate);
}

export const clientPerformanceInstrumentation: ClientInstrumentation = {
  router(router) {
    router.instrument({
      navigate: (call) => measureUpdate("router", call),
      async fetch(call, { formMethod }) {
        // Mutations can revalidate the page. Background reads should leave it alone.
        if (formMethod && formMethod !== "GET") await measureUpdate("router", call);
        else await call();
      },
    });
  },
};
