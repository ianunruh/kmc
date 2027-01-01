import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { MantineProvider } from "@mantine/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { firstIpv4 } from "~/lib/ipam/cidr";
import { IPAM_ANNOTATION_POOL } from "~/lib/ipam/constants";
import { getVmMetrics } from "~/lib/prometheus/vm-metrics.server";
import type { VmDetail } from "~/lib/types";
import { TimeZoneProvider } from "~/lib/time-zone";
import { MetricsChart, metricLines, metricPeak } from "~/ui/metrics-chart";
import { chartTimeTicks } from "~/ui/time-series-chart";
import { vmConnectionAddresses, vmNetworkAddresses } from "~/vms/vm-addresses";
import { VM_DETAIL_ROUTE_ID, vmNetworkPlanes } from "~/vms/vm-detail-shared";
import { VmOverview } from "~/vms/vm-overview";

const vm = { cluster: "demo", namespace: "dev", name: "atlas" };

const podNic = { name: "pod", pod: true, ipAddresses: ["10.0.0.8"] };
const externalNic = { name: "default", multusNetworkName: "bridge-external" };
const dualHome = {
  networks: [podNic, externalNic],
  ipv4Address: "10.0.0.8",
  allocatedIpv4: "192.0.2.3/27",
  annotations: { [IPAM_ANNOTATION_POOL]: "public" },
};

void test("a live pod IP does not hide the allocation on an unlabeled Multus bridge", () => {
  const { networks, unassigned } = vmNetworkAddresses(dualHome);
  assert.equal(networks[0].allocatedIpv4, undefined);
  assert.equal(networks[1].allocatedIpv4, "192.0.2.3");
  assert.deepEqual(unassigned, []);
  assert.deepEqual(vmConnectionAddresses(dualHome), [
    { address: "192.0.2.3", label: "bridge-external · Allocated IPv4" },
  ]);
  assert.deepEqual(networks[0].ipAddresses, podNic.ipAddresses);
});

void test("live Multus IPv4 supersedes the allocation and a Tailscale address appears once", () => {
  const guest = {
    ...dualHome,
    networks: [podNic, { ...externalNic, ipAddresses: ["2001:db8::3", "192.0.2.3"] }],
  };
  assert.equal(vmNetworkAddresses(guest).networks[1].allocatedIpv4, undefined);
  assert.deepEqual(vmConnectionAddresses(guest, "10.0.0.8"), [
    { address: "192.0.2.3", label: "bridge-external · IPv4" },
  ]);
  assert.deepEqual(vmConnectionAddresses(guest, "192.0.2.3"), []);
  assert.deepEqual(vmConnectionAddresses(guest), [
    { address: "192.0.2.3", label: "bridge-external · IPv4" },
  ]);
});

void test("VPC and external allocations follow their pools even when claim order changes", () => {
  const vpc = { ...vm, name: "private" };
  const privateNic = { name: "net0", multusNetworkName: vpc.name, vpc };
  for (const pool of ["private", "vpc:dev/private"]) {
    const guest = {
      networks: [podNic, privateNic, { ...externalNic, ipPool: "public" }],
      allocatedIpv4: "192.0.2.3/27, 10.1.0.2/24",
      annotations: { [IPAM_ANNOTATION_POOL]: `public,${pool}` },
    };
    assert.deepEqual(
      vmNetworkAddresses(guest).networks.map((net) => net.allocatedIpv4),
      [undefined, "10.1.0.2", "192.0.2.3"],
    );
  }
});

void test("ambiguous allocations stay visible without guessing a Multus interface", () => {
  const guest = {
    networks: [externalNic, { name: "net1", multusNetworkName: "shared" }],
    allocatedIpv4: "invalid, 192.0.2.3/27",
    annotations: {},
  };
  const result = vmNetworkAddresses(guest);
  assert.ok(result.networks.every((net) => !net.allocatedIpv4));
  assert.deepEqual(result.unassigned, ["192.0.2.3"]);
  assert.deepEqual(vmConnectionAddresses(guest), [
    { address: "192.0.2.3", label: "Allocated IPv4" },
  ]);
});

void test("a live match identifies the remaining allocation on unlabeled networks", () => {
  const guest = {
    networks: [
      { ...externalNic, ipAddresses: ["2001:db8::3"] },
      { name: "net1", multusNetworkName: "shared", ipAddresses: ["10.1.0.2"] },
    ],
    allocatedIpv4: "10.1.0.2/24,192.0.2.3/27",
    annotations: {},
  };
  const { networks, unassigned } = vmNetworkAddresses(guest);
  assert.equal(networks[0].allocatedIpv4, "192.0.2.3");
  assert.equal(networks[1].allocatedIpv4, undefined);
  assert.deepEqual(unassigned, []);
  assert.deepEqual(
    vmConnectionAddresses(guest).map((entry) => entry.address),
    ["192.0.2.3", "10.1.0.2"],
  );
});

void test("stopped Multus VMs keep their allocated IPv4 endpoint", () => {
  assert.deepEqual(
    vmConnectionAddresses({
      ...dualHome,
      networks: [externalNic],
      ipv4Address: undefined,
    }),
    [{ address: "192.0.2.3", label: "bridge-external · Allocated IPv4" }],
  );
});

void test("pod addresses are a fallback, including for implicit pod networks", () => {
  for (const networks of [[], [podNic], [podNic, externalNic]]) {
    const guest = { networks, annotations: {}, ipv4Address: "10.0.0.8" };
    assert.deepEqual(vmConnectionAddresses(guest), [
      { address: "10.0.0.8", label: "Pod IPv4", pod: true },
    ]);
    assert.deepEqual(vmConnectionAddresses(guest, "100.64.0.12"), []);
    assert.deepEqual(vmConnectionAddresses(guest, undefined, true), []);
    assert.deepEqual(
      vmConnectionAddresses({ ...guest, allocatedIpv4: "192.0.2.3/27" }).map(
        (e) => e.address,
      ),
      ["192.0.2.3"],
    );
  }
});

function renderOverview(guest: Partial<VmDetail>) {
  const router = createMemoryRouter(
    [
      {
        id: VM_DETAIL_ROUTE_ID,
        path: "/",
        element: createElement(VmOverview, {
          user: "ubuntu",
          bindings: [],
          alias: "atlas",
          workspace: "/home/ubuntu",
          devBox: false,
          personal: false,
          browserIde: false,
        }),
      },
    ],
    {
      hydrationData: {
        loaderData: {
          [VM_DETAIL_ROUTE_ID]: {
            vm: {
              ...vm,
              status: "Running",
              volumes: [],
              networks: [],
              annotations: {},
              ...guest,
            },
            prometheusConfigured: false,
          },
        },
      },
    },
  );
  return renderToStaticMarkup(
    createElement(MantineProvider, null, createElement(RouterProvider, { router })),
  );
}

void test("overview keeps configuration and guest SSH visible without metrics", () => {
  const html = renderOverview({
    ...dualHome,
    cpu: "4c",
    memory: "8192Mi",
    volumes: [
      { name: "data", kind: "DataVolume", size: "20Gi" },
      { name: "root", kind: "DataVolume", isRoot: true, size: "80Gi" },
    ],
    nodeName: "worker-1",
    guestAgent: { connected: true, osPrettyName: "Ubuntu 24.04 LTS" },
  });
  assert.match(html, /4 vCPUs · 8 GiB/);
  assert.match(html, /80 GiB/);
  assert.match(html, /Ubuntu 24.04 LTS/);
  assert.match(html, /worker-1/);
  assert.match(html, /ssh ubuntu@<wbr\s*\/?>192\.0\.2\.3/);
  assert.doesNotMatch(html, /Pod IPv4|10\.0\.0\.8/);
});

void test("a pod-only connection offers browser SSH instead of a direct SSH command", () => {
  const html = renderOverview({ networks: [podNic] });
  assert.match(html, /Pod IPv4/);
  assert.match(html, /10\.0\.0\.8/);
  assert.match(html, /href="\/vms\/demo\/dev\/atlas\/terminal"/);
  assert.doesNotMatch(html, /ssh ubuntu@|Copy SSH command|Machine configuration/);
});

void test("inactive VMs show power guidance and available configuration", () => {
  const stopped = renderOverview({
    status: "Stopped",
    instanceType: "standard-2",
    architecture: "amd64",
    runStrategy: "Manual",
  });
  assert.match(stopped, /standard-2/);
  assert.match(stopped, /amd64/);
  assert.match(stopped, /Manual/);
  assert.match(stopped, /Power → Start/);
  assert.doesNotMatch(stopped, /Guest OS|Boot disk|No address reported/);
  const paused = renderOverview({ status: "Paused", networks: [podNic] });
  assert.match(paused, /Power → Unpause/);
  assert.doesNotMatch(paused, /Open SSH terminal/);
});

void test("VM exposure follows the managed VPC and pod attachments independently", () => {
  const vpc = { ...vm, name: "staging" };
  const managed = { name: "net0", multusNetworkName: vpc.name, vpc };
  const other = { name: "net1", multusNetworkName: "external" };
  const pod = { name: "pod", pod: true };
  const podOnly = { vpcPrefill: undefined, hasPodNetwork: true };

  assert.deepEqual(vmNetworkPlanes([]), podOnly);
  assert.deepEqual(vmNetworkPlanes([pod]), podOnly);
  assert.deepEqual(vmNetworkPlanes([pod, other]), podOnly);
  assert.deepEqual(vmNetworkPlanes([other]), {
    vpcPrefill: undefined,
    hasPodNetwork: false,
  });
  assert.deepEqual(vmNetworkPlanes([managed]), {
    vpcPrefill: vpc,
    hasPodNetwork: false,
  });
  assert.deepEqual(vmNetworkPlanes([pod, other, managed]), {
    vpcPrefill: vpc,
    hasPodNetwork: true,
  });
});

void test("time labels fit the plot and keep both ends of the visible range", () => {
  assert.deepEqual(chartTimeTicks(0, 3600, 480, "1h"), [0, 900, 1800, 2700, 3600]);
  assert.deepEqual(chartTimeTicks(0, 3600, 140, "1h"), [0, 1800, 3600]);
  assert.deepEqual(chartTimeTicks(0, 86400, 140, "24h"), [0, 86400]);
  assert.deepEqual(chartTimeTicks(120, 120, 480, "6h"), [120]);
  assert.deepEqual(chartTimeTicks(120, 150, 480, "1h"), [150]);
});

void test("linked metric charts align sparse samples by time and keep zero values", () => {
  const data = { start: 60, end: 120, stepSec: 15, range: "1h" as const };
  const series = [
    {
      id: "rx",
      label: "Receive",
      points: [
        { t: 60, v: 40 },
        { t: 75, v: 0 },
      ],
    },
    {
      id: "tx",
      label: "Transmit",
      points: [
        { t: 90, v: 5 },
        { t: 120, v: 28 },
      ],
    },
  ];
  assert.deepEqual(
    metricLines(series, data).map((line) => line.a),
    [
      [40, 0, null, null, null],
      [null, null, 5, null, 28],
    ],
  );
  const props = {
    initialTimeZone: "UTC",
    initialNow: 0,
    children: createElement(MetricsChart, {
      title: "Network",
      data,
      series,
      cursor: [{ chart: "CPU", index: 1 }, () => {}],
      formatValue: (v) => v + " B/s",
    }),
  };
  const html = renderToStaticMarkup(createElement(TimeZoneProvider, props));
  assert.match(html, /aria-valuetext="Receive 0 B\/s, Transmit — at .*00:01:15 UTC"/);
  assert.match(html, /Partial · 15 sec samples/);
  assert.ok(html.indexOf('class="fl-key"') > html.indexOf('class="fl-plot"'));
  assert.doesNotMatch(html, /<time\b/);
});

void test("VM peaks use simultaneous rates and exclude memory capacity", () => {
  const data = { start: 0, end: 30, stepSec: 15, range: "1h" as const };
  const rx = {
    id: "rx",
    label: "Receive",
    points: [
      { t: 0, v: 20 },
      { t: 15, v: 6 },
      { t: 30, v: 90 },
    ],
  };
  const tx = {
    id: "tx",
    label: "Transmit",
    points: [
      { t: 0, v: 5 },
      { t: 15, v: 14 },
    ],
  };
  const rates = metricLines([rx, tx], data);
  assert.deepEqual(metricPeak(rates, "total"), { label: "Peak total", value: 25 });
  const used = {
    id: "used",
    label: "Used",
    points: [
      { t: 0, v: 4 },
      { t: 15, v: 0 },
    ],
  };
  const domain = { id: "domain", label: "Domain", points: [{ t: 0, v: 32 }] };
  const memory = metricLines([used, domain], data);
  assert.deepEqual(metricPeak(memory, used), { label: "Peak used", value: 4 });
});

function mockMetrics(t: TestContext, samples: (query: string) => string[] | Error) {
  const dir = mkdtempSync(join(tmpdir(), "kmc-metrics-"));
  const env = process.env;
  const config = join(dir, "clusters.yaml");
  t.after(() => {
    process.env = env;
    rmSync(dir, { recursive: true, force: true });
  });
  const url = "https://example.invalid";
  writeFileSync(
    config,
    JSON.stringify({
      clusters: [{ id: vm.cluster, apiServer: url, prometheusUrl: url }],
    }),
  );
  process.env = { ...env, KMC_CLUSTERS_CONFIG: config };

  const queries: string[] = [];
  t.mock.method(globalThis, "fetch", (input: URL) => {
    const query = input.searchParams.get("query")!;
    queries.push(query);
    const values = samples(query);
    if (values instanceof Error) throw values;
    const result = values.length
      ? [
          {
            metric: { node: "worker" },
            values: values.map((value, i) => [i * 15, value]),
          },
        ]
      : [];
    return Response.json({ status: "success", data: { result } });
  });
  return queries;
}

void test("the VM overview only queries CPU and memory and returns the last valid samples", async (t) => {
  const queries = mockMetrics(t, (query) => {
    if (query.includes("cpu_usage")) return ["0.5", "0", "NaN"];
    if (query.includes("memory_resident")) return ["128", "256"];
    return [];
  });
  const snapshot = await getVmMetrics({ ...vm, summaryOnly: true });
  assert.equal(snapshot.empty, false);
  assert.equal(snapshot.current.cpuCores, 0);
  assert.equal(snapshot.current.memoryUsedBytes, undefined);
  assert.equal(snapshot.current.memoryResidentBytes, 256);
  assert.deepEqual(snapshot.charts.cpu[0]?.points, [
    { t: 0, v: 0.5 },
    { t: 15, v: 0 },
  ]);
  assert.equal(snapshot.charts.memory[0]?.id, "resident");
  assert.deepEqual(snapshot.charts.memory[0]?.points, [
    { t: 0, v: 128 },
    { t: 15, v: 256 },
  ]);
  assert.deepEqual(snapshot.charts.network, []);
  assert.deepEqual(snapshot.charts.disk, []);
  assert.equal(queries.length, 3);
  assert.ok(queries.every((q) => /cpu_usage|memory_used|memory_resident/.test(q)));
});

void test("the overview uses only the sparkline that matches the memory reading", async (t) => {
  mockMetrics(t, (query) => {
    if (query.includes("cpu_usage")) return new Error("CPU unavailable");
    if (query.includes("memory_resident")) return ["128", "256"];
    return ["32", "0"];
  });
  const snapshot = await getVmMetrics({ ...vm, summaryOnly: true });
  assert.equal(snapshot.current.memoryUsedBytes, 0);
  assert.deepEqual(snapshot.charts.cpu, []);
  assert.deepEqual(
    snapshot.charts.memory.map((s) => s.id),
    ["used"],
  );
  assert.equal(snapshot.charts.memory[0]?.points.at(-1)?.v, 0);
});

void test("VM charts keep available series when other metrics fail or have no samples", async (t) => {
  mockMetrics(t, (query) => {
    if (query.includes("cpu_usage")) return new Error("CPU unavailable");
    if (query.includes("network_receive")) return ["+Inf"];
    if (query.includes("memory_available")) return ["512"];
    return [];
  });
  const snapshot = await getVmMetrics(vm);
  assert.equal(snapshot.error, "CPU unavailable");
  assert.equal(snapshot.empty, false);
  assert.deepEqual(snapshot.charts.cpu, []);
  assert.deepEqual(snapshot.charts.network, []);
  assert.deepEqual(snapshot.charts.disk, []);
  assert.deepEqual(
    snapshot.charts.memory.map((s) => s.id),
    ["available"],
  );
});

void test("VM metrics distinguish an empty range from a cluster without monitoring", async (t) => {
  const queries = mockMetrics(t, () => []);
  const disabled = await getVmMetrics({ ...vm, cluster: "unmonitored" });
  assert.equal(disabled.configured, false);
  assert.equal(queries.length, 0);
  const snapshot = await getVmMetrics(vm);
  assert.equal(snapshot.configured, true);
  assert.equal(snapshot.empty, true);
  assert.equal(snapshot.error, undefined);
  assert.deepEqual(snapshot.charts, { cpu: [], memory: [], network: [], disk: [] });
});

void test("the VM IPv4 card skips IPv6 and copies only the primary address without a prefix", () => {
  assert.equal(firstIpv4(["2001:db8::1", "192.0.2.4", "192.0.2.5"]), "192.0.2.4");
  assert.equal(firstIpv4([" 192.0.2.15/24 ", "192.0.2.20/24"]), "192.0.2.15");
  assert.equal(firstIpv4(["::1", "invalid", ""]), undefined);
  assert.equal(firstIpv4(), undefined);
});
