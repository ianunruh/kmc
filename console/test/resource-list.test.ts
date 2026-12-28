import assert from "node:assert/strict";
import test from "node:test";
import { resourceListLoader } from "~/lib/resource-list.server";

void test("resource lists scope queries and health to the selected cluster", async (t) => {
  const env = process.env;
  process.env = {
    ...env,
    KMC_CLUSTERS_CONFIG: "test/no-clusters.yaml",
    KMC_CONTEXTS: "homelab,prod-sjc1",
  };
  t.after(() => {
    process.env = env;
  });

  const home = { id: "homelab", reachable: false };
  const prod = { id: "prod-sjc1", reachable: true };
  const loader = resourceListLoader(async (cluster) => ({
    queried: cluster,
    clusters: [home, prod],
  }));
  const load = (search: string) =>
    loader({ request: new Request(`https://console.example/vms${search}`) });

  const initial = await load("?q=box");
  assert.equal(initial.queried, prod.id);
  assert.deepEqual(initial.clusters, [prod]);
  assert.deepEqual(initial.clusterFilter, { ids: [home.id, prod.id], value: prod.id });

  const other = await load("?cluster=homelab");
  assert.equal(other.queried, home.id);
  assert.deepEqual(other.clusters, [home]);
  assert.equal(other.clusterFilter.value, home.id);

  const all = await load("?cluster=*&namespace=default");
  assert.equal(all.queried, undefined);
  assert.deepEqual(all.clusters, [home, prod]);
  assert.equal(all.clusterFilter.value, null);

  await assert.rejects(
    load("?cluster=missing"),
    (error: unknown) => error instanceof Response && error.status === 404,
  );
  process.env.KMC_CONTEXTS = "homelab";
  const fallback = await load("");
  assert.equal(fallback.queried, undefined);
  assert.deepEqual(fallback.clusterFilter, { ids: [home.id], value: null });
});
