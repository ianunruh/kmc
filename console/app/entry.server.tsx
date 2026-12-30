import { PassThrough } from "node:stream";
import { createReadableStreamFromReadable } from "@react-router/node";
import { isbot } from "isbot";
import { renderToPipeableStream } from "react-dom/server";
import { ServerRouter, type EntryContext, type HandleErrorFunction } from "react-router";
import { logServerError } from "./lib/errors";
import {
  getServerPerformanceTrace,
  serverPerformanceInstrumentation,
} from "./performance/performance.server";

export const streamTimeout = 5_000;
export const instrumentations = [serverPerformanceInstrumentation];

export const handleError: HandleErrorFunction = (error, { request }) => {
  if (request.signal.aborted) return;
  const url = new URL(request.url);
  const origin = request.headers.get("Origin");
  logServerError("route", error, {
    method: request.method,
    path: url.pathname,
    requestOrigin: url.origin,
    browserOrigin: origin ? (URL.parse(origin)?.origin ?? "invalid") : undefined,
  });
};

export default function handleRequest(
  request: Request,
  status: number,
  headers: Headers,
  context: EntryContext,
) {
  // React Router does not forward headers from errors thrown by middleware.
  if (status === 401) headers.set("Cache-Control", "no-store");
  if (request.method === "HEAD") return new Response(null, { status, headers });

  return new Promise<Response>((resolve, reject) => {
    const waitForAll = context.isSpaMode || isbot(request.headers.get("user-agent"));
    const ssr = getServerPerformanceTrace()?.start(
      "ssr",
      waitForAll ? "all ready" : "shell",
    );
    let shellRendered = false;
    const { abort, pipe } = renderToPipeableStream(
      <ServerRouter context={context} url={request.url} />,
      {
        [waitForAll ? "onAllReady" : "onShellReady"]() {
          shellRendered = true;
          ssr?.finish();
          const body = new PassThrough();
          body.once("close", () => clearTimeout(timeout));
          const stream = createReadableStreamFromReadable(body);
          headers.set("Content-Type", "text/html");
          pipe(body);
          resolve(new Response(stream, { status, headers }));
        },
        onShellError(error) {
          clearTimeout(timeout);
          ssr?.finish("error");
          reject(error);
        },
        onError(error) {
          status = 500;
          if (shellRendered) console.error(error);
        },
      },
    );
    // Allow time for rejected Suspense boundaries to flush after the data timeout.
    const timeout = setTimeout(abort, streamTimeout + 1_000);
  });
}
