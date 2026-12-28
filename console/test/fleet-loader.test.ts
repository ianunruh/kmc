import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { fleet, fleetUpdate } from "~/fleet/fleet.server";
import { emptyCluster, forView, refreshing } from "~/fleet/model";
import { metricQueries } from "~/fleet/metrics.server";
import { project } from "~/fleet/inventory.server";

void test("the selected tab controls Prometheus work and which detailed rows cross the wire", () => {
  const c = emptyCluster("test", 0);
  project(c, {
    Nodes: [{ metadata: { name: "one" } }],
    VMs: [
      {
        metadata: {
          name: "api",
          namespace: "app",
          annotations: { "kmc.ianunruh.com/owner": "sam" },
        },
      },
    ],
    Namespaces: [{ metadata: { name: "app" } }],
    PVCs: [{ metadata: { name: "data", namespace: "app" } }],
  });
  const overview = forView(c, "Overview");
  assert.equal(overview.counts.ownedVMs, 1);
  assert.deepEqual([overview.namespaces, overview.claims, overview.vms], [[], [], []]);
  assert.equal(forView(c, "Storage").claims.length, 1);
  assert.equal(forView(c, "Ownership").vms[0].owner, "sam");
  assert.equal(forView(c, "Health").namespaces.length, 1);
  assert.equal(metricQueries(c, "Overview").instant.NamespaceCPU, undefined);
  assert(metricQueries(c, "Ownership").instant.NamespaceCPU);
  assert.deepEqual(metricQueries(c, "Health").range, {});
  assert.deepEqual(Object.keys(metricQueries(c, "Network").range), ["rx", "tx"]);
});

void test("only fresh successful rows can remain visible during a pending refresh", () => {
  const previous = emptyCluster("a", 100);
  previous.sources.Nodes = "ok";
  const next = emptyCluster("a", 120);
  next.pending = "inventory";
  assert.equal(refreshing(next, previous, 120000).stale, true);
  assert.equal(refreshing(next, previous, 131000), next);
  assert.equal(refreshing(next, { ...previous, id: "b" }, 120000), next);
  assert.equal(
    refreshing({ ...next, pending: undefined }, previous, 120000).stale,
    undefined,
  );
  next.sources.Nodes = "forbidden";
  assert.equal(refreshing(next, previous, 120000), next);
});

void test("cold Fleet previews nodes while a list waits, overlaps authorized metrics, and shares pending requests", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kmc-fleet-"));
  const env = process.env;
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const sockets = new Set<number>();
  const requests: string[] = [];
  let reviews = 0;
  let queries = 0;
  let allow = true;
  let earlyQuery = false;
  const server = createServer(async (req, res) => {
    const path = req.url!.split("?")[0];
    const send = (value: unknown) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (path.includes("selfsubjectaccessreviews")) {
      reviews++;
      return send({ status: { allowed: allow } });
    }
    if (path.startsWith("/api/v1/query")) {
      if (!reviews) earlyQuery = true;
      queries++;
      return send({ status: "success", data: { result: [] } });
    }
    requests.push(path);
    sockets.add(req.socket.remotePort!);
    if (path.endsWith("/deployments")) await blocked;
    const items = path.endsWith("/nodes")
      ? [
          {
            metadata: { name: "worker" },
            status: { conditions: [{ type: "Ready", status: "True" }] },
          },
        ]
      : [];
    if (req.headers["accept-encoding"] !== "gzip") return res.end("gzip missing");
    res.writeHead(200, { "Content-Encoding": "gzip" });
    res.end(gzipSync(JSON.stringify({ items })));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    release();
    server.close();
    server.closeAllConnections();
    process.env = env;
    rmSync(dir, { recursive: true, force: true });
  });
  const address = server.address();
  assert(address && typeof address !== "string");
  const url = "http://127.0.0.1:" + address.port;
  const registry = join(dir, "registry.json");
  const config = join(dir, "config.json");
  const id = "fixture";
  writeFileSync(
    registry,
    JSON.stringify({ clusters: [{ id, apiServer: url, prometheusUrl: url }] }),
  );
  writeFileSync(
    config,
    JSON.stringify({
      apiVersion: "v1",
      kind: "Config",
      "current-context": id,
      clusters: [
        { name: id, cluster: { server: url, "insecure-skip-tls-verify": true } },
      ],
      contexts: [{ name: id, context: { cluster: id, user: id } }],
      users: [{ name: id, user: { token: "test" } }],
    }),
  );
  process.env = {
    ...env,
    KMC_CLUSTERS_CONFIG: registry,
    KMC_AUTH_MODE: "kubeconfig",
    KUBECONFIG: config,
  };
  const first = await fleet(new URLSearchParams());
  assert.equal(first.clusters[0].nodes, 1);
  assert.equal(first.clusters[0].pending, "inventory");
  assert.equal(reviews, 1);
  assert(!earlyQuery && queries > 0);
  const params = new URLSearchParams({ end: String(first.end) });
  const result = fleetUpdate(id, params);
  release();
  const full = await result;
  assert.equal(full.pending, undefined);
  assert.equal(full.sources.Deployments, "ok");
  assert.equal(full.sources.Prometheus, "ok");
  assert.equal(requests.filter((p) => p.endsWith("/pods")).length, 1);
  assert(!requests.some((p) => p.includes("replicasets")));
  assert(sockets.size < requests.length);
  assert.equal(reviews, 1);
  const count = queries;
  const warm = await fleetUpdate(id, params);
  assert.equal(warm.cached?.metrics, true);
  assert.equal(queries, count);
  allow = false;
  params.set("view", "network");
  const denied = await fleetUpdate(id, params);
  assert.equal(denied.sources.Prometheus, "forbidden");
  assert.deepEqual(denied.history, {});
  params.delete("view");
  const afterDenial = await fleetUpdate(id, params);
  assert.equal(afterDenial.sources.Prometheus, "forbidden");
  assert.deepEqual(afterDenial.history, {});
  assert.equal(queries, count);
  await assert.rejects(
    fleetUpdate("unknown", params),
    (e: unknown) => e instanceof Response && e.status === 404,
  );
});
