import assert from "node:assert/strict";
import test from "node:test";
import { inventory, fleet } from "~/fleet/fleet.server";
import { inventoryList, paths, project, type Resource } from "~/fleet/inventory.server";
import {
  canReadMonitoring,
  combine,
  linkAlerts,
  loadMetrics,
  metricQueries,
} from "~/fleet/metrics.server";
import { emptyCluster, ratio, reportingScope, slots, summarize } from "~/fleet/model";

function node(name = "compute.1"): Resource {
  return {
    metadata: { name, labels: { "kubevirt.io/schedulable": "true" } },
    status: {
      allocatable: { cpu: "8500m", memory: "40Gi", "devices.kubevirt.io/kvm": "1k" },
      conditions: [{ type: "Ready", status: "True" }],
    },
  };
}
const metadata = { name: "api", namespace: "dev" };
const pod: Resource = {
  metadata,
  spec: {
    nodeName: "compute.1",
    containers: [{ resources: { requests: { cpu: "500m", memory: "512Mi" } } }],
  },
  status: { phase: "Running", conditions: [{ type: "Ready", status: "True" }] },
};
const response = (items: Resource[], token = "") =>
  Response.json({ items, metadata: { continue: token } });

void test("inventory keeps capacity and pod request arithmetic within the worker pool", () => {
  const c = emptyCluster("a", 0);
  const control = node("cp");
  control.metadata.labels!["node-role.kubernetes.io/control-plane"] = "";
  project(c, {
    Nodes: [node(), control],
    Pods: [
      pod,
      { ...pod, spec: { ...pod.spec, nodeName: "cp" } },
      { ...pod, status: { phase: "Succeeded" } },
    ],
  });
  assert.equal(c.ready, 2);
  assert.equal(c.workers.length, 1);
  const w = c.workers[0];
  assert.equal(w.cpu, 8.5);
  assert.equal(w.kvm, true);
  assert.equal(w.cpuReq, 0.5);
  assert.equal(w.ramReq, 0.5);
  assert.equal(c.namespaces[0].cpuReq, 0.5);
  assert.equal(c.counts.running, 2);
  assert.equal(slots(w, 4, 16), 2);
  assert.equal(slots({ ...w, ramReq: 25 }, 4, 16), 0);
  assert.equal(slots({ ...w, cordoned: true }, 4, 16), 0);
  assert.equal(slots({ ...w, ready: false }, 4, 16), 0);
  assert.match(metricQueries(c).range.cpu!, /compute\\\\\.1/);
});

void test("intentional shutdowns, paused guests and explicit ownership stay distinct", () => {
  const c = emptyCluster("a", 0);
  project(c, {
    VMs: [
      {
        metadata: {
          ...metadata,
          annotations: { "kmc.ianunruh.com/owner": "sam", private: "do-not-serialize" },
        },
        spec: { runStrategy: "Halted" },
        status: { printableStatus: "Stopped" },
      },
      {
        metadata: { ...metadata, name: "vm2" },
        spec: { running: false },
        status: { printableStatus: "Stopped" },
      },
      {
        metadata: { ...metadata, name: "vm3" },
        spec: { runStrategy: "Always" },
        status: { printableStatus: "Stopped" },
      },
    ],
    Guests: [{ metadata, spec: { paused: true } }],
    Routers: [
      {
        metadata: { ...metadata, name: "gateway" },
        status: { phase: "Pending", vmName: "api" },
      },
    ],
    PVCs: [
      {
        metadata,
        spec: {
          storageClassName: "local-rook-hdd",
          resources: { requests: { storage: "1Ti" } },
        },
        status: { phase: "Bound" },
      },
    ],
  });
  assert.equal(c.counts.off, 2);
  assert.equal(c.counts.vmFailures, 1);
  assert.equal(c.counts.paused, 1);
  assert.equal(c.vms[0].owner, "sam");
  assert.equal(c.vms[1].owner, undefined);
  assert.equal(c.problems.find((p) => p.tab === "Network")?.level, "review");
  assert.equal(c.namespaces[0].blockGiB, 0);
  assert(!JSON.stringify(c).includes("do-not-serialize"));
});

void test("group pending pods under their Deployment through ReplicaSet controller references", () => {
  const c = emptyCluster("a", 0);
  const pending: Resource = {
    metadata: {
      ...metadata,
      ownerReferences: [{ name: "rs", kind: "ReplicaSet", controller: true }],
    },
    status: {
      phase: "Pending",
      containerStatuses: [{ state: { waiting: { reason: "ImagePullBackOff" } } }],
    },
  };
  project(c, {
    Deployments: [{ metadata, spec: { replicas: 3 }, status: { readyReplicas: 1 } }],
    ReplicaSets: [
      {
        metadata: {
          ...metadata,
          name: "rs",
          ownerReferences: [{ name: "api", kind: "Deployment", controller: true }],
        },
      },
    ],
    Pods: [pending, pending],
  });
  assert.equal(c.problems.length, 1);
  assert.match(c.problems[0].evidence, /2 pod.*ImagePullBackOff/);
  assert.equal(c.counts.waiting, 2);
});

void test("pagination follows opaque tokens and a failed page never yields partial inventory", async () => {
  const calls: string[] = [];
  const data = await inventory("a", async (path) => {
    calls.push(path);
    if (path.startsWith(paths.Nodes)) return response([node()]);
    if (path.startsWith(paths.Pods))
      return path.includes("continue=")
        ? new Response("", { status: 403 })
        : response([pod], "a+b/c");
    if (path.includes("cluster.x-k8s.io/v1beta2"))
      return new Response("", { status: 404 });
    return response([]);
  });
  assert(calls.some((p) => p.includes("continue=a%2Bb%2Fc")));
  assert(calls.some((p) => p.includes("cluster.x-k8s.io/v1beta1")));
  assert.equal(data.sources.Pods, "forbidden");
  assert.equal(data.counts.running, undefined);
  assert.equal(summarize([data]).cpuReq, null);
  assert.equal(
    await inventoryList(
      async () => new Response("", { status: 404 }),
      "Guests",
      () => assert.fail(),
    ),
    "absent",
  );
});

void test("forbidden nodes short circuit, monitoring access fails closed and unknown clusters are rejected", async () => {
  const blocked = await inventory("blocked", async (path) => {
    assert(path.startsWith(paths.Nodes));
    return new Response("", { status: 403 });
  });
  assert.equal(summarize([blocked]).online.length, 0);
  for (const allowed of [true, false]) {
    assert.equal(
      await canReadMonitoring(async (path, init) => {
        assert.equal(path, "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews");
        assert(typeof init?.body === "string");
        const target = JSON.parse(init.body).spec.resourceAttributes;
        assert.equal(target.namespace, "monitoring");
        assert.equal(target.subresource, "proxy");
        return Response.json({ status: { allowed } });
      }),
      allowed,
    );
  }
  assert.equal(
    await canReadMonitoring(async () =>
      Response.json({ status: { allowed: true, evaluationError: "failed" } }),
    ),
    false,
  );
  await assert.rejects(
    fleet(new URLSearchParams({ cluster: "../../unknown" })),
    (e: unknown) => e instanceof Response && e.status === 404,
  );
});

void test("same-name workers in different clusters stay distinct and missing samples cannot look idle", () => {
  const a = emptyCluster("a", 0),
    b = emptyCluster("b", 0);
  for (const c of [a, b]) {
    c.sources.Nodes = "ok";
    c.sources.Pods = "ok";
    project(c, { Nodes: [node()] });
  }
  a.history.cpu = [1];
  assert.equal(summarize([a, b]).reading("cpu"), null);
  const covered = reportingScope(summarize([a, b]), "cpu");
  assert.equal(covered.reading("cpu"), 1);
  assert.equal(covered.cpu, 8.5);
  assert.deepEqual(
    covered.online.map((c) => c.id),
    ["a"],
  );
  b.workers[0].cpu = 1.5;
  b.history.cpu = [0];
  const s = summarize([a, b]);
  assert.equal(reportingScope(s, "cpu").online.length, 2);
  assert.equal(ratio(s.reading("cpu"), s.cpu), 0.1);
  assert.equal(s.workers.length, 2);
  const points = combine(
    [
      {
        metric: {},
        values: [
          [0, "1"],
          [300, "0"],
          [600, "NaN"],
        ],
      },
      {
        metric: {},
        values: [
          [300, "2"],
          [600, "1"],
        ],
      },
    ],
    21600,
    "6h",
    2,
  );
  assert.equal(points.length, 73);
  assert.deepEqual(points.slice(0, 4), [null, 2, null, null]);
});

void test("Overview and Network choose bond0 before ens18 for each worker and direction", () => {
  const c = emptyCluster("a", 0);
  const control = node("cp");
  control.metadata.labels!["node-role.kubernetes.io/control-plane"] = "";
  project(c, { Nodes: [control, node("compute.1"), node("compute2")] });
  const { range } = metricQueries(c, "Network");
  const overview = metricQueries(c, "Overview").range;
  for (const [metric, direction] of [
    ["rx", "receive"],
    ["tx", "transmit"],
  ] as const) {
    const expr = range[metric]!;
    assert.equal(expr, overview[metric]);
    assert.doesNotMatch(expr, /bytes_physical/);
    assert.match(expr, /\* 8 \/ 1e6$/);
    const branches = expr.split(" or on(nodename) ");
    assert.equal(branches.length, 2);
    for (const [i, device] of ["bond0", "ens18"].entries()) {
      const branch = branches[i];
      assert(
        branch.includes(
          `max by(nodename) (rate(node_network_${direction}_bytes_total{job="node-exporter",device="${device}"}[5m])`,
        ),
      );
      assert(
        branch.includes(
          'node_uname_info{job="node-exporter",nodename=~"compute\\\\.1|compute2"}',
        ),
      );
    }
  }
});

void test("worker uplinks retain idle workers and exclude missing exporters from traffic totals", async (t) => {
  const c = emptyCluster("a", 0);
  c.sources.Nodes = "ok";
  project(c, { Nodes: [node("host"), node("vm"), node("offline")] });
  const end = 21600;
  const { range } = metricQueries(c, "Network");
  t.mock.method(globalThis, "fetch", async (input: URL) => {
    const query = input.searchParams.get("query");
    const result =
      query === range.rx || query === range.tx
        ? [
            {
              metric: { nodename: "host" },
              values: [
                [end - 300, "90"],
                [end, query === range.rx ? "80" : "10"],
              ],
            },
            {
              metric: { nodename: "vm" },
              values: [[end, query === range.rx ? "0" : "15"]],
            },
          ]
        : [];
    return Response.json({ status: "success", data: { result } });
  });
  const result = await loadMetrics(
    structuredClone(c),
    { url: "https://example.invalid" },
    "6h",
    end,
    {
      identity: "test-uplinks",
      complete: Promise.resolve(c),
      view: "Network",
    },
  );
  const stats = summarize([result]);
  assert.equal(stats.reporting, 2);
  assert.equal(stats.reading("rx"), 80);
  assert.equal(stats.reading("tx"), 25);
  assert.equal(result.history.rx?.at(-2), null);
  assert.equal(result.workers[1].rx, 0);
  assert.equal(result.workers[2].rx, undefined);
  assert.equal(result.workers[2].tx, undefined);
});

void test("two alert names for one failed bond merge without hiding a second node", () => {
  const c = emptyCluster("a", 0);
  project(c, { Nodes: [node()] });
  const common = { master: "bond0", instance: "worker1", nodename: "compute.1" };
  const sample = (metric: Record<string, string>, n: string) => ({
    metric,
    value: [0, n] as [number, string],
  });
  linkAlerts(
    c,
    [
      sample({ ...common, stat: "node_bonding_active" }, "1"),
      sample({ ...common, stat: "node_bonding_slaves" }, "2"),
    ],
    [
      sample({ ...common, alertname: "CephNodeNetworkBondDegraded" }, "1"),
      sample({ ...common, alertname: "NodeBondingDegraded" }, "1"),
      sample({ ...common, instance: "worker2", alertname: "NodeBondingDegraded" }, "1"),
    ],
  );
  assert.equal(c.problems.length, 2);
  assert.match(
    c.problems[0].evidence,
    /1\/2.*CephNodeNetworkBondDegraded.*NodeBondingDegraded/,
  );
});

void test("partial Prometheus failure retains other time series and joins PVC samples by namespace", async (t) => {
  const c = emptyCluster("a", 0);
  c.sources.PVCs = "ok";
  project(c, {
    Nodes: [node()],
    PVCs: ["dev", "test"].map((namespace) => ({
      metadata: { name: "db", namespace },
      status: { phase: "Bound" },
    })),
  });
  t.mock.method(globalThis, "fetch", async (input: URL) => {
    const expr = input.searchParams.get("query")!;
    if (expr.includes("container_cpu")) return new Response("", { status: 503 });
    let result: unknown[] = [];
    if (expr.includes("kubelet_volume_stats_") && input.pathname.endsWith("query")) {
      result = ["used", "capacity"].map((key, i) => ({
        metric: {
          __name__: "kubelet_volume_stats_" + key + "_bytes",
          namespace: "dev",
          persistentvolumeclaim: "db",
        },
        value: [21600, String((i ? 100 : 93) * 2 ** 30)],
      }));
    }
    if (expr.includes("container_memory") && input.pathname.endsWith("query_range"))
      result = [{ metric: { node: "compute.1" }, values: [[21600, "16"]] }];
    return Response.json({ status: "success", data: { result } });
  });
  await loadMetrics(c, { url: "https://example.invalid" }, "6h", 21600);
  assert.equal(c.sources.cpu, "unavailable");
  assert.equal(c.history.ram?.at(-1), 16);
  assert.equal(c.volume, "dev/db");
  assert.equal(c.claims[1].used, undefined);
  assert(c.problems.some((p) => p.title.includes("93.0%")));
});
