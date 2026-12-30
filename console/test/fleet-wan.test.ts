import assert from "node:assert/strict";
import test from "node:test";
import { loadMetrics } from "~/fleet/metrics.server";
import { emptyCluster, fleetView, type Probe, type Tab } from "~/fleet/model";
import { probeQueries } from "~/fleet/icmp.server";
import { reading } from "~/fleet/us-map";

const cloudflare = { path: "wan", instance: "1.1.1.1" };
const remote = { path: "remote", instance: "east.example.test", target_cluster: "east" };
const end = 21600;
const client = { url: "https://example.invalid" };

void test("map readings use the inspected metric and interval independently of the latest probe", () => {
  const probe: Probe = {
    instance: remote.instance,
    rtt: 28,
    success: true,
    latency: [12.6, null, null, 9],
    errors: [0, 100, null, 2.5],
    failed: 5,
    probes: 100,
  };
  const inspect = (metric: "latency" | "errors", index: number) =>
    reading(probe, "blue", { metric, index, time: new Date() });

  assert.equal(reading(probe, "blue", null).value, "28 ms");
  assert.equal(inspect("latency", 0).value, "13 ms");
  assert.equal(inspect("errors", 0).value, "0.00%");
  assert.equal(inspect("latency", 1).value, "Failed");
  assert.equal(inspect("errors", 1).value, "100.00%");
  assert.equal(inspect("errors", 1).up, false);
  assert.equal(inspect("latency", 2).value, "No data");
  assert.equal(inspect("errors", 2).value, "No data");
  assert.equal(inspect("errors", 3).value, "2.50%");
  assert.equal(inspect("latency", 3).value, "9 ms");

  probe.success = false;
  probe.rtt = null;
  assert.equal(inspect("latency", 0).up, true);
  assert.equal(reading(probe, "blue", null).value, "Failed");
  probe.errors = [];
  assert.equal(inspect("errors", 0).value, "No data");
  assert.equal(inspect("latency", 0).value, "13 ms");
});

function load(view: Tab, identity: string, id = "west") {
  const c = emptyCluster(id, end);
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
  const wan = await load(fleetView(new URLSearchParams("view=wan")), "tabs", "prod-sjc1");
  assert.deepEqual(wan.wan, []);
  assert.equal(wan.backbone, undefined);
  assert.equal(wan.sources.WAN, "empty");
  assert.equal(queries.length, 4);
  for (const query of queries) {
    assert.match(
      query,
      /job="blackbox-exporter",module="icmp",path="wan",instance="1\.1\.1\.1"/,
    );
    assert.match(query, /job="blackbox-exporter",module="icmp",path="remote"/);
    assert.doesNotMatch(query, /path="local"|8\.8\.8\.8|http_2xx|backbone/);
  }
  const { range } = probeQueries("WAN", 3600);
  assert.match(
    range.latency,
    /phase="rtt".*and ignoring\(phase\).*== 1.*\[3600s:15s\].*\* 1000/,
  );
  assert.match(range.probes, /count_over_time\(probe_success.*\[3600s\]/);
  assert.match(range.successes, /sum_over_time\(probe_success.*\[3600s\]/);
});

void test("Backbone requests only prod-sjc1 probes and distinguishes providers and PoPs", async (t) => {
  const view = fleetView(new URLSearchParams("view=backbone"));
  assert.equal(view, "Backbone");
  const { current, range } = probeQueries("Backbone", 300);
  const core = {
    path: "backbone",
    pop: "SJC2",
    provider: "HE",
    instance: "72.52.92.137",
  };
  const peer = { ...core, provider: "Xfinity", instance: "64.71.191.234" };
  const denver = { ...peer, pop: "DEN1", instance: "184.105.45.202" };
  const queries: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    const query = url.searchParams.get("query")!;
    if (query.includes("probe_")) queries.push(query);
    let result: unknown[] = [];
    if (query === current) {
      result = [
        { metric: peer, value: [end, "0"] },
        { metric: denver, value: [end, "1"] },
        { metric: { ...denver, phase: "rtt" }, value: [end, "0.025"] },
        { metric: { ...core, phase: "rtt" }, value: [end, "0.0035"] },
        { metric: core, value: [end, "1"] },
      ];
    } else if (query === range.latency) {
      result = [{ metric: peer, values: [[end - 300, "1.2"]] }];
    } else if (query === range.probes) {
      result = [core, peer, denver].map((metric) => ({ metric, values: [[end, "20"]] }));
    } else if (query === range.successes) {
      result = [
        { metric: denver, values: [[end, "19"]] },
        { metric: peer, values: [[end, "17"]] },
        { metric: core, values: [[end, "20"]] },
      ];
    }
    return Response.json({ status: "success", data: { result } });
  });
  const other = await load(view, "other", "homelab");
  assert.equal(other.backbone, undefined);
  assert.equal(other.sources.Backbone, undefined);
  assert.equal(queries.length, 0);
  const c = await load(view, "prod", "prod-sjc1");
  assert.equal(queries.length, 4);
  for (const query of queries) {
    assert.match(query, /job="blackbox-exporter",module="icmp",path="backbone"/);
    assert.doesNotMatch(query, /path="(wan|remote|local)"|target_cluster/);
    if (query !== current) assert.match(query, /by \(path,instance,pop,provider\)/);
  }
  assert.equal(c.wan, undefined);
  assert.equal(c.sources.Backbone, "ok");
  assert.equal(c.sources["Backbone latency"], "ok");
  assert.equal(c.backbone?.length, 3);
  const he = c.backbone?.find((p) => p.provider === "HE");
  const xfinity = c.backbone?.find((p) => p.instance === peer.instance);
  const den = c.backbone?.find((p) => p.instance === denver.instance);
  assert(he && xfinity && den);
  assert.deepEqual(
    [den.pop, den.provider, den.rtt, den.failed, den.errors.at(-1)],
    ["DEN1", "Xfinity", 25, 1, 5],
  );
  assert.deepEqual([he.pop, he.rtt, he.failed, he.probes], ["SJC2", 3.5, 0, 20]);
  assert.deepEqual(
    [xfinity.pop, xfinity.rtt, xfinity.failed, xfinity.probes],
    ["SJC2", null, 3, 20],
  );
  assert.deepEqual(xfinity.latency.slice(-2), [1.2, null]);
  assert.deepEqual(xfinity.errors.slice(-2), [null, 15]);
});

void test("WAN aligns each path by label and time and counts failures across unequal buckets", async (t) => {
  const { current, range } = probeQueries("WAN", 300);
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
    } else if (query === range.latency) {
      result = [
        {
          metric: cloudflare,
          values: [
            [300, "10"],
            [end, "12.5"],
          ],
        },
      ];
    } else if (query === range.probes) {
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
    } else if (query === range.successes) {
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
