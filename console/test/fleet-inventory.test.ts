import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { inventory } from "~/fleet/collect.server";
import { inventoryList, paths, type Resource } from "~/fleet/inventory.server";
import { coverageWarning, emptyCluster, summarize } from "~/fleet/model";
import { cache } from "~/fleet/cache.server";

function pod(name: string, namespace = "app", phase = "Pending") {
  return {
    metadata: {
      namespace,
      name: "pod-" + name,
      ownerReferences: [
        { kind: "ReplicaSet", name, uid: name + "-uid", controller: true },
      ],
    },
    status: { phase, conditions: [{ type: "Ready", status: "True" }] },
  };
}
const page = (items: Resource[] = []) => Response.json({ items });
const notFound = () => new Response("", { status: 404 });

void test("Fleet counts Helm-only caches, prefers a migrated CR and links unready caches", async () => {
  const deploy = {
    metadata: {
      namespace: "app",
      name: "valkey",
      labels: { "app.kubernetes.io/name": "valkey", "helm.sh/chart": "valkey-1" },
    },
    spec: { template: { spec: { containers: [{ name: "valkey" }] } } },
    status: { readyReplicas: 1 },
  };
  const load = (code: number) =>
    inventory("test", async (path) => {
      if (path.startsWith(paths.Deployments)) return page([deploy]);
      if (path.startsWith(paths.Caches))
        return code === 200
          ? page([{ metadata: deploy.metadata, status: { ready: false } }])
          : new Response("", { status: code });
      return page();
    });
  const helm = await load(404);
  assert.equal(summarize([helm]).cacheCount("readyCaches"), 1);
  const migrated = await load(200);
  assert.equal(migrated.counts.caches, 1);
  assert.equal(summarize([migrated]).cacheCount("readyCaches"), 0);
  assert.ok(migrated.problems.some((p) => p.href === "/caches/test/app/valkey"));
  assert.equal(summarize([await load(403)]).cacheCount("caches"), null);
});

void test("inventory accepts mixed gzip and plain pages, counts wire bytes and rejects a broken page", async () => {
  const compressed = gzipSync(
    JSON.stringify({
      items: [pod("ok", "app", "Running")],
      metadata: { continue: "next" },
    }),
  );
  const data = await inventory("test", async (path, init) => {
    assert.equal(new Headers(init?.headers).get("accept-encoding"), "gzip");
    if (path.startsWith(paths.Pods)) {
      if (path.includes("continue")) return page();
      return new Response(compressed, { headers: { "Content-Encoding": "gzip" } });
    }
    if (path.startsWith(paths.PVCs))
      return new Response("not gzip", { headers: { "Content-Encoding": "gzip" } });
    return page();
  });
  assert.equal(data.counts.running, 1);
  assert.equal(
    data.timings.Pods.bytes,
    compressed.byteLength + JSON.stringify({ items: [] }).length,
  );
  assert.equal(data.timings.Pods.requests, 2);
  assert.equal(data.sources.PVCs, "unavailable");
  assert.equal(data.counts.claims, undefined);
  assert.equal(data.sources.ReplicaSets, undefined);
});

void test("only affected ReplicaSet owners are fetched, deduplicated by namespace, and checked by UID", async () => {
  const reads: string[] = [];
  const data = await inventory("test", async (path) => {
    reads.push(path);
    if (path.startsWith(paths.Pods))
      return page([
        pod("api"),
        pod("api"),
        pod("api", "other"),
        pod("ok", "app", "Running"),
        pod("done", "app", "Succeeded"),
        pod("failed", "app", "Failed"),
        {
          ...pod("deleted"),
          metadata: { ...pod("deleted").metadata, deletionTimestamp: "now" },
        },
      ]);
    if (path.includes("/replicasets/")) {
      const namespace = path.split("/")[5];
      return Response.json({
        metadata: {
          namespace,
          name: "api",
          uid: namespace === "app" ? "api-uid" : "replacement",
          ownerReferences: [{ name: "backend", kind: "Deployment", controller: true }],
        },
      });
    }
    return page();
  });
  assert.deepEqual(reads.filter((p) => p.includes("/replicasets")).sort(), [
    "/apis/apps/v1/namespaces/app/replicasets/api",
    "/apis/apps/v1/namespaces/other/replicasets/api",
  ]);
  assert.equal(data.problems.length, 2);
  assert.equal(
    data.problems.find((p) => p.resource === "app/backend")?.evidence,
    "2 pod(s) affected.",
  );
  assert(data.problems.some((p) => p.resource === "other/api"));
  assert.equal(data.sources.ReplicaSets, "unavailable");
  assert.equal(coverageWarning(data), null);
});

void test("ReplicaSet access denial and a burst of unhealthy pods leave all findings visible with bounded reads", async () => {
  for (const status of [403, 404, 500]) {
    let active = 0,
      peak = 0;
    const data = await inventory("test", async (path) => {
      if (path.startsWith(paths.Pods))
        return page(Array.from({ length: 100 }, (_, i) => pod("api-" + i)));
      if (!path.includes("replicasets")) return page();
      active++;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active--;
      return new Response("", { status });
    });
    assert.equal(data.problems.length, 100);
    assert.equal(data.sources.ReplicaSets, status === 403 ? "forbidden" : "unavailable");
    assert(peak <= 2);
    assert(data.timings.ReplicaSets.requests! <= (status === 403 ? 2 : 12));
    assert.equal(coverageWarning(data), null);
  }
});

void test("unsupported APIs are informational, but missing built-ins or missing continuation pages degrade coverage", async () => {
  const c = emptyCluster("x", 0);
  c.sources.Guests = await inventoryList(
    async () => notFound(),
    "Guests",
    () => assert.fail(),
  );
  assert.equal(coverageWarning(c), null);
  c.sources.Deployments = await inventoryList(
    async () => notFound(),
    "Deployments",
    () => assert.fail(),
  );
  assert.match(coverageWarning(c)!, /Deployments unavailable/);
  const data = await inventory("x", async (path) => {
    if (!path.startsWith(paths.Buckets)) return page();
    return path.includes("continue")
      ? notFound()
      : Response.json({
          items: [{ metadata: { name: "x" } }],
          metadata: { continue: "more" },
        });
  });
  assert.equal(data.sources.Buckets, "unavailable");
  assert.equal(data.counts.buckets, undefined);
});

void test("discovery and slower inventory reads remain isolated by effective identity and do not cache denials", async () => {
  let guests = 0,
    services = 0,
    addresses = 0,
    nodes = 0;
  async function read(path: string) {
    if (path.startsWith(paths.Nodes)) nodes++;
    if (path.includes("cluster.x-k8s.io")) {
      guests++;
      return notFound();
    }
    if (path.startsWith(paths.Services)) services++;
    if (path.startsWith(paths.Addresses)) {
      addresses++;
      return new Response("", { status: 403 });
    }
    return page();
  }
  for (const identity of ["a", "a", "b"]) await inventory("x", read, { identity });
  assert.deepEqual(
    { guests, services, addresses, nodes },
    { guests: 4, services: 2, addresses: 3, nodes: 3 },
  );
});

void test("in-flight work is shared, and a failed load can be retried", async () => {
  const lookup = cache<number>(2);
  const load = () =>
    lookup(
      ["x"],
      () => 1000,
      async () => {
        throw new Error("network");
      },
    );
  const first = load();
  const second = load();
  assert.equal(first.value, second.value);
  await assert.rejects(first.value, /network/);
  assert.equal(
    await lookup(
      ["x"],
      () => 1000,
      async () => 42,
    ).value,
    42,
  );
});
