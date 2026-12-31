import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { gzipSync } from "node:zlib";
import { fleet, fleetUpdate, networkMap } from "~/fleet/fleet.server";
import { runWithActor } from "~/lib/auth/actor.server";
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

function configureClusters(t: TestContext, endpoints: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "kmc-fleet-"));
  const env = process.env;
  t.after(() => {
    process.env = env;
    rmSync(dir, { recursive: true, force: true });
  });
  const registry = join(dir, "registry.json");
  const config = join(dir, "config.json");
  const ids = Object.keys(endpoints);
  writeFileSync(
    registry,
    JSON.stringify({
      clusters: ids.map((id) => ({
        id,
        apiServer: endpoints[id],
        prometheusUrl: endpoints[id],
      })),
    }),
  );
  writeFileSync(
    config,
    JSON.stringify({
      apiVersion: "v1",
      kind: "Config",
      "current-context": ids[0],
      clusters: ids.map((name) => ({
        name,
        cluster: { server: endpoints[name], "insecure-skip-tls-verify": true },
      })),
      contexts: ids.map((name) => ({ name, context: { cluster: name, user: name } })),
      users: ids.map((name) => ({ name, user: { token: "test" } })),
    }),
  );
  process.env = {
    ...env,
    KMC_CLUSTERS_CONFIG: registry,
    KMC_AUTH_MODE: "kubeconfig",
    KUBECONFIG: config,
  };
}

void test("cold Fleet previews nodes while a list waits, overlaps authorized metrics, and shares pending requests", async (t) => {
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
  });
  const address = server.address();
  assert(address && typeof address !== "string");
  const url = "http://127.0.0.1:" + address.port;
  const id = "fixture";
  configureClusters(t, { [id]: url });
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

void test("home only queries current map probes after checking access, including on cache hits", async (t) => {
  const queries: string[] = [];
  const reviews: string[] = [];
  const unexpected: string[] = [];
  let deny = "";
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    const source = url.pathname.split("/")[1];
    res.setHeader("Content-Type", "application/json");
    if (url.pathname.endsWith("/selfsubjectaccessreviews")) {
      let body = "";
      for await (const chunk of req) body += chunk;
      const { verb, resource, namespace, subresource } =
        JSON.parse(body).spec.resourceAttributes;
      reviews.push(
        [source, verb, namespace, resource, subresource].filter(Boolean).join("/"),
      );
      return res.end(
        JSON.stringify({
          status: { allowed: source !== "prod-sjc1" || resource !== deny },
        }),
      );
    }
    if (!url.pathname.endsWith("/api/v1/query")) {
      unexpected.push(url.pathname);
      return res.writeHead(500).end();
    }
    const query = url.searchParams.get("query")!;
    queries.push(source + " " + query);
    const metric = query.includes('path="backbone"')
      ? { path: "backbone", instance: "router", pop: "DEN1", provider: "HE" }
      : {
          path: "remote",
          instance: "site",
          target_cluster: source === "homelab" ? "prod" : "homelab",
        };
    const result = [
      { metric, value: [100, source === "homelab" ? "0" : "1"] },
      { metric: { ...metric, phase: "rtt" }, value: [100, "0.025"] },
    ];
    res.end(JSON.stringify({ status: "success", data: { result } }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert(address && typeof address !== "string");
  const base = "http://127.0.0.1:" + address.port;
  configureClusters(t, {
    "prod-sjc1": base + "/prod-sjc1",
    homelab: base + "/homelab",
    other: base + "/other",
  });

  const snapshot = await networkMap("backbone");
  assert.deepEqual(snapshot.readings, [{ id: "DEN1", success: true, rtt: 25 }]);
  assert.deepEqual(reviews.sort(), [
    "prod-sjc1/get/monitoring/services/proxy",
    "prod-sjc1/list/nodes",
    "prod-sjc1/list/pods",
  ]);
  assert.equal(queries.length, 1);
  assert.match(
    queries[0],
    /^prod-sjc1 probe_success.*path="backbone",provider="HE",pop=~"SJC2\|DEN1\|MCI3"/,
  );
  assert.deepEqual(await networkMap("backbone"), snapshot);
  assert.equal(queries.length, 1);
  await runWithActor({ user: "another", groups: [] }, () => networkMap("backbone"));
  assert.equal(queries.length, 2);

  for (deny of ["nodes", "pods", "services"]) {
    assert.deepEqual((await networkMap("backbone")).readings, []);
  }
  assert.equal(queries.length, 2);
  deny = "";
  assert.deepEqual(await networkMap("backbone"), snapshot);
  assert.equal(queries.length, 3);

  const wan = await networkMap("wan");
  assert.deepEqual(wan.readings, [
    { id: "prod-sjc1", success: true, rtt: 25 },
    { id: "homelab", success: false, rtt: null },
  ]);
  assert.equal(queries.length, 5);
  for (const q of queries.slice(3)) assert.match(q, /path="remote",target_cluster/);
  for (const q of queries) {
    assert.match(q, /probe_success.* or probe_icmp_duration_seconds.*phase="rtt"/);
    assert.doesNotMatch(q, /\[|1\.1\.1\.1|path="wan"|path="local"/);
  }
  deny = "pods";
  assert.deepEqual((await networkMap("wan")).readings, [wan.readings[1]]);
  assert.deepEqual(unexpected, []);
});
