import http from "node:http";
import https from "node:https";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { k8sFetch } from "~/lib/k8s/clients.server";
import type { Read } from "./inventory.server";

const decompress = promisify(gunzip);

// Scope sockets to one cluster and identity. The Kubernetes client supplies the
// TLS options and repeated impersonation headers on every request.
export function fleetRead(kc: Parameters<typeof k8sFetch>[0]): Read {
  const Agent = kc.getCurrentCluster()?.server.startsWith("http:")
    ? http.Agent
    : https.Agent;
  const agent = new Agent({ keepAlive: true, maxSockets: 6, timeout: 5000 });
  return (path, init) =>
    k8sFetch(
      kc,
      path,
      { ...init, agent, signal: init?.signal ?? AbortSignal.timeout(3500) },
      3500,
    );
}

export type Transfer = { requests: number; bytes: number };

// k8sFetch uses Node's HTTP stack, which leaves encoded bodies untouched.
// Only opt in for inventory reads. Small pages may still arrive uncompressed.
export function inventoryReader(
  read: Read,
  signal: AbortSignal,
  transfer: Transfer,
): Read {
  return async (path) => {
    signal.throwIfAborted();
    transfer.requests++;
    const response = await read(path, { signal, headers: { "Accept-Encoding": "gzip" } });
    const bytes = Buffer.from(await response.arrayBuffer());
    transfer.bytes += bytes.length;
    const encoding = response.headers.get("content-encoding");
    if (encoding && encoding !== "identity" && encoding !== "gzip")
      throw new Error("Unsupported inventory encoding");
    const body =
      encoding === "gzip"
        ? await decompress(bytes, { maxOutputLength: 64 * 1024 * 1024 })
        : bytes;
    signal.throwIfAborted();
    return new Response(body, { status: response.status });
  };
}
