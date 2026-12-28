import assert from "node:assert/strict";
import test from "node:test";
import { loadMetrics } from "~/fleet/metrics.server";
import { emptyCluster, fleetView, type Tab } from "~/fleet/model";
import { wanQueries } from "~/fleet/wan.server";

const cloudflare = { path: "wan", instance: "1.1.1.1" };
const remote = { path: "remote", instance: "east.example.test", target_cluster: "east" };
const end = 21600;
const client = { url: "https://example.invalid" };

function load(view: Tab, identity: string) {
  const c = emptyCluster("west", end);
  return loadMetrics(structuredClone(c), client, "6h", end, {
    identity,
    complete: Promise.resolve(c),
    view,
  });
}

void test("only WAN requests the Cloudflare and remote ICMP probes", async (t) => {
  const queries: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    const query = url.searchParams.get("query")!;
    if (query.includes("probe_")) queries.push(query);
    return Response.json({ status: "success", data: { result: [] } });
  });
  const network = await load("Network", "tabs");
  assert.equal(network.wan, undefined);
  assert.equal(queries.length, 0);
  const wan = await load(fleetView(new URLSearchParams("view=wan")), "tabs");
  assert.deepEqual(wan.wan, []);
  assert.equal(wan.sources.WAN, "empty");
  assert.equal(queries.length, 4);
  for (const query of queries) {
    assert.match(
      query,
      /job="blackbox-exporter",module="icmp",path="wan",instance="1\.1\.1\.1"/,
    );
    assert.match(query, /job="blackbox-exporter",module="icmp",path="remote"/);
    assert.doesNotMatch(query, /path="local"|8\.8\.8\.8|http_2xx/);
  }
  const { range } = wanQueries(3600);
  assert.match(
    range["WAN latency"],
    /phase="rtt".*and ignoring\(phase\).*== 1.*\[3600s:15s\].*\* 1000/,
  );
  assert.match(range["WAN probes"], /count_over_time\(probe_success.*\[3600s\]/);
  assert.match(range["WAN successes"], /sum_over_time\(probe_success.*\[3600s\]/);
});

void test("WAN aligns each path by label and time and counts failures across unequal buckets", async (t) => {
  const { current, range } = wanQueries(300);
  const starts: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    const query = url.searchParams.get("query");
    if (url.pathname.endsWith("query_range")) starts.push(url.searchParams.get("start")!);
    let result: unknown[] = [];
    if (query === current) {
      result = [
        { metric: { ...remote, phase: "rtt" }, value: [end, "5"] },
        { metric: cloudflare, value: [end, "1"] },
        { metric: remote, value: [end, "0"] },
        { metric: { ...cloudflare, phase: "rtt" }, value: [end, "0.0125"] },
      ];
    } else if (query === range["WAN latency"]) {
      result = [
        {
          metric: cloudflare,
          values: [
            [300, "10"],
            [end, "12.5"],
          ],
        },
      ];
    } else if (query === range["WAN probes"]) {
      result = [
        { metric: remote, values: [[end, "20"]] },
        {
          metric: cloudflare,
          values: [
            [300, "10"],
            [end, "20"],
          ],
        },
      ];
    } else if (query === range["WAN successes"]) {
      result = [
        {
          metric: cloudflare,
          values: [
            [300, "9"],
            [end, "20"],
          ],
        },
        { metric: remote, values: [[end, "0"]] },
      ];
    }
    return Response.json({ status: "success", data: { result } });
  });
  const c = await load("WAN", "paths");
  assert.deepEqual(starts, ["300", "300", "300"]);
  assert.equal(c.wan?.length, 2);
  const cf = c.wan?.find((p) => p.path === "wan");
  const site = c.wan?.find((p) => p.path === "remote");
  assert(cf && site);
  assert.deepEqual([cf.target, cf.success, cf.rtt], ["Cloudflare", true, 12.5]);
  assert.equal(cf.latency.length, 72);
  assert.deepEqual(cf.latency.slice(0, 2), [10, null]);
  assert.equal(cf.latency.at(-1), 12.5);
  assert.deepEqual(cf.errors.slice(0, 2), [10, null]);
  assert.equal(cf.errors.at(-1), 0);
  assert.deepEqual([cf.failed, cf.probes], [1, 30]);
  assert.deepEqual([site.target, site.success, site.rtt], ["east", false, null]);
  assert.deepEqual([site.failed, site.probes, site.errors.at(-1)], [20, 20, 100]);
});

void test("missing probe results leave gaps without losing available RTT history", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    const query = url.searchParams.get("query")!;
    if (query.includes("sum_over_time")) return new Response(null, { status: 503 });
    const result = query.includes("avg_over_time")
      ? [{ metric: remote, values: [[end - 300, "30"]] }]
      : query.includes("count_over_time")
        ? [{ metric: remote, values: [[end - 300, "20"]] }]
        : [];
    return Response.json({ status: "success", data: { result } });
  });
  const c = await load("WAN", "partial");
  assert.equal(c.sources["WAN successes"], "unavailable");
  const site = c.wan?.[0];
  assert(site);
  assert.deepEqual(site.latency.slice(-2), [30, null]);
  assert.deepEqual([site.success, site.failed, site.probes], [null, null, null]);
  assert(site.errors.every((v) => v == null));
});
