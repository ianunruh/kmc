import { AsyncLocalStorage } from "node:async_hooks";
import type {
  InstrumentationHandlerResult,
  MiddlewareFunction,
  ServerInstrumentation,
} from "react-router";
import { isPublicPath } from "~/lib/auth/paths.server";

type MetricName = "server" | "ssr" | "loader" | "action" | "api";
type Status = number | "error";
type Span = { name: MetricName; value: string };

const maxMetrics = 32;
const maxDescriptionLength = 320;
const maxTimingBytes = 3_800;

export class ServerPerformanceTrace {
  readonly #spans: Span[] = [];

  start(name: MetricName, description: string) {
    const span: Span = { name, value: "" };
    this.#spans.push(span);
    const start = performance.now();
    return {
      finish(status?: Status) {
        if (span.value) return;
        span.value = formatMetric(name, description, performance.now() - start, status);
      },
    };
  }

  serverTimingHeader() {
    const finished = this.#spans.filter((span) => span.value);
    // Reserve space for route and SSR timings even on large multi-cluster pages.
    const summary = finished.filter((span) => span.name !== "api");
    const calls = finished.filter((span) => span.name === "api");
    const included = new Set<Span>();
    let remaining = maxTimingBytes;
    for (const span of [...summary, ...calls]) {
      if (included.size === maxMetrics) break;
      if (span.value.length + 2 > remaining) continue;
      remaining -= span.value.length + 2;
      included.add(span);
    }
    const values = finished
      .filter((span) => included.has(span))
      .map((span) => span.value);
    const omitted = finished.length - values.length;
    if (omitted)
      values.push(`omitted;desc="${omitted} metric${omitted === 1 ? "" : "s"}"`);
    return values.join(", ");
  }
}

function formatMetric(
  name: MetricName,
  description: string,
  ms: number,
  status?: Status,
) {
  const suffix = status === undefined ? "" : ` [${status}]`;
  // Truncate before escaping so a trailing quote or backslash cannot break the header.
  const limit = maxDescriptionLength - suffix.length;
  const label =
    description.length > limit ? description.slice(0, limit - 3) + "..." : description;
  const escaped = label.replace(/[^ -~]/g, " ").replace(/["\\]/g, "\\$&");
  return `${name};dur=${ms.toFixed(1)};desc="${escaped}${suffix}"`;
}

// Kubernetes and Prometheus clients run below the router, including in parallel loaders.
const traces = new AsyncLocalStorage<ServerPerformanceTrace>();

export function getServerPerformanceTrace() {
  return traces.getStore();
}

export const serverPerformanceMiddleware = (async ({ url }, next) => {
  // Public auth and credential endpoints must not advertise internal API calls.
  if (isPublicPath(url.pathname)) return next();
  const trace = new ServerPerformanceTrace();
  const request = trace.start("server", "request");
  const response = await traces.run(trace, next);
  request.finish(response.status);
  response.headers.append("Server-Timing", trace.serverTimingHeader());
  return response;
}) satisfies MiddlewareFunction<Response>;

export const serverPerformanceInstrumentation: ServerInstrumentation = {
  route(route) {
    async function measure(
      name: "loader" | "action",
      call: () => Promise<InstrumentationHandlerResult>,
    ) {
      const span = getServerPerformanceTrace()?.start(name, route.id);
      const result = await call();
      span?.finish(result.status === "error" ? "error" : undefined);
    }
    route.instrument({
      loader: (call) => measure("loader", call),
      action: (call) => measure("action", call),
    });
  },
};

function apiDescription(method: string, target: URL | string) {
  const url = URL.parse(target);
  if (!url) return `${method} unknown`;
  for (const key of new Set(url.searchParams.keys())) {
    if (
      /authorization|credential|key|password|secret|token|signature|command|continue/i.test(
        key,
      )
    ) {
      url.searchParams.set(key, "redacted");
    }
  }
  return `${method.toUpperCase()} ${url.host}${url.pathname}${url.search}`;
}

export async function timedRequest<T>(
  method: string,
  target: URL | string,
  send: () => Promise<T>,
  statusOf: (response: T) => number,
): Promise<T> {
  const span = getServerPerformanceTrace()?.start("api", apiDescription(method, target));
  try {
    const response = await send();
    span?.finish(statusOf(response));
    return response;
  } catch (error) {
    span?.finish("error");
    throw error;
  }
}
