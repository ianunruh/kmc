import assert from "node:assert/strict";
import { once } from "node:events";
import { cacheDisplayName, cachePath } from "~/caches/options";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  createCache,
  deleteCache,
  getCache,
  getCachePassword,
  getCacheYaml,
  listCaches,
  listCacheTargets,
} from "~/caches/caches.server";
import {
  cacheInventory,
  summarizeCache,
  type Valkey,
  type Deployment,
} from "~/caches/inventory.server";
import {
  buildCacheManifest,
  CACHE_ALLOWED_LABEL,
  CACHE_LABELS,
} from "~/caches/template.server";
import {
  cacheHitRatio,
  cacheSelector,
  getCacheMetrics,
} from "~/lib/prometheus/cache-metrics.server";

const input = {
  cluster: "test",
  namespace: "tools",
  name: "sessions",
  size: "small",
  persistence: "none",
};
const tracking = {
  "argocd.argoproj.io/tracking-id": "tools:hyperspike.io/Valkey:tools/sessions",
};
const metadata = {
  name: input.name,
  namespace: input.namespace,
  uid: "original",
  resourceVersion: "7",
  labels: CACHE_LABELS,
};
const cr: Valkey = {
  kind: "Valkey",
  metadata,
  spec: { standalone: true },
  status: { ready: true },
};
const helm: Deployment = {
  kind: "Deployment",
  metadata: {
    ...metadata,
    labels: { "app.kubernetes.io/name": "valkey", "helm.sh/chart": "valkey-0.12.1" },
    annotations: tracking,
  },
  spec: {
    template: {
      spec: {
        containers: [
          { name: "valkey", image: "docker.io/valkey/valkey:9.1.3" },
          {
            name: "metrics",
            env: [
              {
                name: "REDIS_PASSWORD",
                valueFrom: { secretKeyRef: { name: "users", key: "default" } },
              },
            ],
          },
        ],
      },
    },
  },
  status: { readyReplicas: 1 },
};

void test("create builds authenticated, monitored standalones and constrains memory and storage", () => {
  const cache = buildCacheManifest(input);
  assert.equal(cache.apiVersion, "hyperspike.io/v1");
  assert.equal(cache.spec.standalone, true);
  assert.equal(cache.spec.anonymousAuth, false);
  assert.ok("emptyDir" in cache.spec);
  assert.deepEqual(cache.spec.emptyDir, {});
  assert.ok(!("storage" in cache.spec));
  assert.match(cache.spec.extraConfig, /maxmemory 128mb\nmaxmemory-policy allkeys-lru/);
  assert.ok(
    cache.spec.networkPolicy.enabled &&
      cache.spec.prometheus &&
      cache.spec.serviceMonitor,
  );
  assert.equal(
    cache.spec.networkPolicy.metrics[0].namespaceSelector.matchLabels[
      "kubernetes.io/metadata.name"
    ],
    "monitoring",
  );
  const persistent = buildCacheManifest({ ...input, persistence: "aof", size: "medium" });
  assert.ok(!("emptyDir" in persistent.spec));
  assert.equal(persistent.spec.storage?.spec.resources.requests.storage, "4Gi");
  assert.equal(
    persistent.spec.persistentVolumeClaimRetentionPolicy?.whenDeleted,
    "Delete",
  );
  assert.match(persistent.spec.extraConfig, /noeviction/);
  for (const invalid of [
    { name: "-oops" },
    { name: "x".repeat(55) },
    { name: "9a" },
    { size: "__proto__" },
    { persistence: "yes" },
    { namespace: "../ns" },
  ]) {
    assert.throws(() => buildCacheManifest({ ...input, ...invalid }));
  }
});

void test("GitOps tracking takes precedence over KMC labels. Legacy deployments remain read-only and deduplicate by service", () => {
  const tracked = { ...cr, metadata: { ...metadata, annotations: tracking } };
  const rows = cacheInventory(
    "test",
    [tracked],
    [
      helm,
      { ...helm, metadata: { ...helm.metadata, namespace: "second" } },
      { ...helm, metadata: { ...metadata, name: "unrelated" } },
    ],
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].kind, "Valkey");
  assert.equal(rows[0].owner, "GitOps");
  assert.equal(rows[0].app, "tools");
  assert.equal(rows[0].generatedPassword, false);
  assert.equal(rows[1].source, "Helm");
  assert.equal(rows[1].version, "9.1.3");
  assert.deepEqual(rows[1].secret, { name: "users", key: "default" });
  assert.equal(rows[1].host, "sessions.second.svc");
  assert.equal(
    summarizeCache("test", {
      ...cr,
      metadata: { ...metadata, labels: { "app.kubernetes.io/managed-by": "kmc" } },
    }).owner,
    "External",
  );
  assert.equal(
    summarizeCache("test", {
      ...cr,
      metadata: { ...metadata, generation: 2 },
      status: { ready: true, observedGeneration: 1 },
    }).status,
    "Progressing",
  );
});

void test("cache labels lead with the application namespace and keep URL identities intact", () => {
  const id = { ...input, namespace: "infisical", name: "valkey" };
  assert.equal(cacheDisplayName(id), "infisical");
  assert.equal(cachePath(id), "/caches/test/infisical/valkey");
  assert.equal(cacheDisplayName(input), "tools / sessions");
});

async function mockApi(t: TestContext, handler: RequestListener) {
  const dir = mkdtempSync(join(tmpdir(), "kmc-cache-"));
  const env = process.env;
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    process.env = env;
    rmSync(dir, { recursive: true, force: true });
  });
  const addr = server.address();
  assert(addr && typeof addr !== "string");
  const url = `http://127.0.0.1:${addr.port}`;
  const config = join(dir, "kubeconfig");
  const registry = join(dir, "clusters.yaml");
  writeFileSync(
    config,
    JSON.stringify({
      clusters: [
        { name: "test", cluster: { server: url, "insecure-skip-tls-verify": true } },
      ],
      contexts: [{ name: "test", context: { cluster: "test", user: "test" } }],
      users: [{ name: "test", user: {} }],
      "current-context": "test",
    }),
  );
  writeFileSync(
    registry,
    JSON.stringify({ clusters: [{ id: "test", apiServer: url, prometheusUrl: url }] }),
  );
  process.env = {
    ...env,
    KUBECONFIG: config,
    KMC_CLUSTERS_CONFIG: registry,
    KMC_AUTH_MODE: "kubeconfig",
    KMC_AUTH_PROVIDER: "github",
  };
}

async function readBody(req: IncomingMessage) {
  let body = "";
  for await (const chunk of req) body += chunk;
  return JSON.parse(body);
}

void test("server rechecks the namespace allowlist, guards against adoption and builds the expected create request", async (t) => {
  let enabled = false,
    collision = true;
  const posts: unknown[] = [];
  await mockApi(t, async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    const path = req.url!.split("?")[0];
    const ns = {
      metadata: { name: "tools", labels: { [CACHE_ALLOWED_LABEL]: String(enabled) } },
      status: { phase: "Active" },
    };
    if (path === "/readyz") return res.end("ok");
    if (path === "/api/v1/namespaces") return res.end(JSON.stringify({ items: [ns] }));
    if (path === "/api/v1/namespaces/tools") return res.end(JSON.stringify(ns));
    if (collision && path.endsWith("/services/valkey")) return res.end("{}");
    if (collision && path.endsWith("persistentvolumeclaims/valkey-data-sessions-0"))
      return res.end("{}");
    if (req.method === "POST") {
      posts.push(await readBody(req));
      return res.end("{}");
    }
    res.writeHead(404);
    res.end("{}");
  });
  await assert.rejects(createCache(input), /not enabled/);
  enabled = true;
  assert.deepEqual((await listCacheTargets()).targets, [
    { cluster: "test", namespace: "tools", defaultTaken: true },
  ]);
  await assert.rejects(createCache(input), /conflicts/);
  assert.equal(posts.length, 0);
  collision = false;
  assert.equal((await listCacheTargets()).targets[0].defaultTaken, false);
  await createCache(input);
  assert.deepEqual(posts, [buildCacheManifest(input)]);
});

void test("deletion and credentials require the current KMC owner and UID even for a forged request", async (t) => {
  let gitops = true;
  let secretOwner = "wrong";
  let secretReads = 0;
  const deletes: unknown[] = [];
  await mockApi(t, async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.method === "DELETE") {
      deletes.push(await readBody(req));
      return res.end("{}");
    }
    if (req.url!.includes("/secrets/")) {
      secretReads++;
      return res.end(
        JSON.stringify({
          metadata: {
            ownerReferences: [
              {
                kind: "Valkey",
                name: "sessions",
                apiVersion: "hyperspike.io/v1",
                controller: true,
                uid: secretOwner,
              },
            ],
          },
          data: { password: Buffer.from("example").toString("base64") },
        }),
      );
    }
    return res.end(
      JSON.stringify({
        ...cr,
        metadata: { ...metadata, annotations: gitops ? tracking : undefined },
        spec: { extraConfig: "requirepass sensitive-value" },
        status: { liveConfig: [{ directive: "requirepass", value: "sensitive-value" }] },
      }),
    );
  });
  assert.doesNotMatch(await getCacheYaml(input), /sensitive-value/);
  assert.doesNotMatch(JSON.stringify(await getCache(input)), /sensitive-value/);
  await assert.rejects(deleteCache(input, "original"), /KMC-managed/);
  await assert.rejects(getCachePassword(input, "original"), /outside KMC/);
  assert.equal(secretReads, 0);
  gitops = false;
  await assert.rejects(deleteCache(input, "stale"), /KMC-managed/);
  assert.equal(deletes.length, 0);
  await assert.rejects(getCachePassword(input, "original"), /not issued/);
  secretOwner = "original";
  assert.equal(await getCachePassword(input, "original"), "example");
  await deleteCache(input, "original");
  assert.deepEqual(deletes, [
    { preconditions: { uid: "original", resourceVersion: "7" } },
  ]);
});

void test("a cluster without the CRD still serves Helm caches and rejects unrelated Deployment lookups", async (t) => {
  await mockApi(t, (req, res) => {
    res.setHeader("Content-Type", "application/json");
    const path = req.url!.split("?")[0];
    if (path === "/readyz") return res.end("ok");
    if (path.includes("hyperspike.io")) {
      res.writeHead(404);
      return res.end("{}");
    }
    if (path === "/apis/apps/v1/deployments")
      return res.end(JSON.stringify({ items: [helm] }));
    if (path.endsWith("/sessions")) return res.end(JSON.stringify(helm));
    res.end(JSON.stringify({ ...helm, metadata: { name: "other" } }));
  });
  const { items, errors } = await listCaches();
  assert.deepEqual(errors, []);
  assert.equal(items.length, 1);
  assert.equal((await getCache(input)).owner, "GitOps");
  await assert.rejects(getCache({ ...input, name: "other" }), { status: 404 });
});

void test("cache metrics isolate services and exporter types and omit idle or incomplete hit rates", async (t) => {
  const cache = summarizeCache("test", cr);
  assert.equal(
    cacheSelector(cache),
    'namespace="tools",service="sessions-metrics",endpoint="valkey-metrics"',
  );
  assert.match(cacheSelector({ ...cache, kind: "Deployment" }), /endpoint="metrics"/);
  const hits = {
    id: "hits",
    label: "Hits",
    points: [
      { t: 1, v: 3 },
      { t: 2, v: 0 },
      { t: 3, v: 4 },
    ],
  };
  assert.deepEqual(
    cacheHitRatio(hits, {
      ...hits,
      points: [
        { t: 1, v: 1 },
        { t: 2, v: 0 },
      ],
    }).points,
    [{ t: 1, v: 75 }],
  );
  const queries: string[] = [];
  await mockApi(t, (req, res) => {
    const p = new URL(req.url!, "http://test").searchParams;
    queries.push(p.get("query")!);
    if (p.get("query")?.includes("redis_net_output_bytes_total")) {
      res.writeHead(503);
      return res.end();
    }
    const end = Number(p.get("end"));
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        status: "success",
        data: {
          resultType: "matrix",
          result: [
            {
              metric: { __name__: "redis_up" },
              values: [
                [end - 300, "NaN"],
                [end, "1"],
              ],
            },
          ],
        },
      }),
    );
  });
  const response = await getCacheMetrics(cache, "24h");
  assert.ok("metrics" in response);
  assert.equal(response.partial, true);
  assert.deepEqual(response.metrics.output.points, []);
  assert.equal(response.metrics.up.points.length, 1);
  assert.equal(response.metrics.ratio.points[0].v, 50);
  assert.equal(response.end - response.start, 86400);
  assert.ok(queries.length > 0 && queries.every((q) => q.includes(cacheSelector(cache))));
});
