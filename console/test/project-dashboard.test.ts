import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { MantineProvider } from "@mantine/core";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { TimeZoneProvider } from "~/lib/time-zone";
import { ScopeContext } from "~/shell/scope";
import Dashboard from "~/routes/dashboard";
import Home from "~/routes/home";
import {
  projectDashboard,
  loadProject,
  type ProjectDashboardData,
} from "~/projects/dashboard.server";
import {
  KMC_BACKEND_LABEL_SELECTOR,
  KMC_HTTP_ROUTE_LABEL_SELECTOR,
  KMC_LABEL_RESOURCE,
  KMC_RESOURCE_DEVBOX,
  VM_ALLOWED_LABEL,
} from "~/lib/k8s/constants";

const cluster = "west";
const namespace = "demo";
const base = "/api/v1/namespaces/demo";
const url = (path: string) => new URL(path, "https://cluster.example");
const meta = (name: string) => ({ name, namespace });
const rows = (...items: unknown[]) => Response.json({ items });
const denied = () => new Response(null, { status: 403 });

function renderProject(
  project:
    | ProjectDashboardData
    | {
        cluster: string;
        projects: { cluster: string; namespace: string }[];
        partial: string[];
      },
  home = false,
) {
  const directory = "projects" in project;
  const selection = {
    cluster: project.cluster,
    namespace: directory ? null : project.namespace,
  };
  const router = createMemoryRouter(
    [
      {
        id: "root",
        path: "/",
        children: [
          { id: "home", index: true, Component: Home },
          { id: "dashboard", path: "dashboard", Component: Dashboard },
        ],
      },
    ],
    {
      initialEntries: [
        home
          ? "/?region=west&project=demo"
          : directory
            ? "/dashboard?region=*"
            : "/dashboard?region=west&project=demo",
      ],
      hydrationData: { loaderData: { root: {}, home: null, dashboard: project } },
    },
  );
  const children = createElement(
    ScopeContext.Provider,
    { value: selection },
    createElement(RouterProvider, { router }),
  );
  const clock = { initialTimeZone: "UTC", initialNow: Date.now(), children };
  return renderToStaticMarkup(
    createElement(MantineProvider, null, createElement(TimeZoneProvider, clock)),
  );
}

void test("the dashboard directory keeps same-name projects in different regions distinct", () => {
  const html = renderProject({
    cluster: "*",
    projects: [
      { cluster: "west", namespace: "demo" },
      { cluster: "east", namespace: "demo" },
    ],
    partial: ["north"],
  });
  assert.match(html, /href="\/dashboard\?region=west&amp;project=demo"/);
  assert.match(html, /href="\/dashboard\?region=east&amp;project=demo"/);
  assert.match(html, />Projects<\/h1>/);
  assert.match(html, /Could not list projects in north/);
  assert.doesNotMatch(html, /Launch VM|Network latency/);
});

void test("invalid namespace paths never reach the project inventory", async () => {
  await assert.rejects(
    loadProject("prod-sjc1", "../other", new AbortController().signal),
    (e: unknown) => e instanceof Response && e.status === 404,
  );
});

void test("dashboard reads only the selected namespace and projects paginated health and count data", async () => {
  const calls: URL[] = [];
  const result = await projectDashboard(cluster, namespace, async (path) => {
    const request = url(path);
    calls.push(request);
    if (path === base)
      return Response.json({
        metadata: { name: namespace, labels: { [VM_ALLOWED_LABEL]: "true" } },
      });
    switch (request.pathname.split("/").at(-1)) {
      case "virtualmachines":
        if (request.searchParams.has("continue"))
          return rows(
            {
              metadata: {
                ...meta("dev"),
                labels: { [KMC_LABEL_RESOURCE]: KMC_RESOURCE_DEVBOX },
              },
              status: { printableStatus: "Running" },
            },
            {
              metadata: { namespace: "other", name: "hidden" },
              status: { printableStatus: "Error" },
            },
          );
        return Response.json({
          items: [
            {
              metadata: meta("worker"),
              spec: { template: { private: "hidden" }, runStrategy: "Always" },
              status: { printableStatus: "Stopped" },
            },
          ],
          metadata: { continue: "p/+2" },
        });
      case "services":
        return rows(
          { metadata: meta("internal"), spec: { type: "ClusterIP" } },
          { metadata: meta("edge"), spec: { type: "LoadBalancer" } },
        );
      case "resourcequotas":
        return rows({
          metadata: meta("compute"),
          status: { hard: { "requests.cpu": "4" }, used: { "requests.cpu": "3200m" } },
        });
      case "events":
        return rows(
          ...Array.from({ length: 14 }, (_, i) => ({
            metadata: meta("event-" + i),
            type: i === 0 ? "Warning" : "Normal",
            reason: "Event-" + i,
            series: {
              lastObservedTime: new Date(1700000000000 + i * 1000).toISOString(),
              count: 3,
            },
          })),
          { metadata: { namespace: "other" }, type: "Warning", message: "hidden" },
        );
      default:
        return rows();
    }
  });
  assert.ok(
    calls.every((r) => r.pathname === base || r.pathname.includes("/namespaces/demo/")),
  );
  const service = (resource: string) =>
    calls.find((r) => r.pathname.endsWith("/" + resource));
  assert.equal(
    service("services")?.searchParams.get("labelSelector"),
    KMC_BACKEND_LABEL_SELECTOR,
  );
  assert.equal(
    service("httproutes")?.searchParams.get("labelSelector"),
    KMC_HTTP_ROUTE_LABEL_SELECTOR,
  );
  assert.ok(calls.some((r) => r.searchParams.get("continue") === "p/+2"));
  assert.equal(result.counts["/vms"], 2);
  assert.equal(result.counts["/dev-boxes"], 1);
  assert.equal(result.counts["/load-balancers"], 1);
  assert.equal(result.problems[0]?.href, "/vms/west/demo/worker");
  assert.equal(result.quotas[0].resources[0].percent, 80);
  assert.equal(result.recent.length, 10);
  assert.equal(result.recent[0].reason, "Event-13");
  assert.equal(result.warnings.length, 1);
  assert.equal(result.warnings[0].count, 3);
  assert.doesNotMatch(JSON.stringify(result), /hidden/);
  const html = renderProject(result);
  assert.match(html, /Virtual Machines<strong>2<\/strong>/);
  assert.match(html, /Databases<\/a>/);
  assert.doesNotMatch(html, /<strong>0<\/strong>/);
  assert.match(html, /Project overview/);
  assert.match(html, /href="\/dev-boxes\?owner=\*&amp;cluster=west&amp;namespace=demo"/);
  assert.match(html, /href="\/vms\/create\?cluster=west&amp;namespace=demo"/);
  assert.match(html, /href="\/namespaces\/west\/demo"/);
  assert.doesNotMatch(html, /Network latency/);
  const home = renderProject(result, true);
  assert.match(home, /Network latency/);
  assert.match(home, /href="\/vms\/create\?cluster=west&amp;namespace=demo"/);
  assert.doesNotMatch(home, /Project overview|Recent events/);
});

void test("failed pages, missing permissions and zero counts stay distinct", async () => {
  const result = await projectDashboard(cluster, namespace, async (path) => {
    const { pathname, searchParams } = url(path);
    if (pathname.endsWith("/virtualmachines")) {
      if (searchParams.has("continue")) throw new Error("interrupted");
      return Response.json({
        items: [{ metadata: meta("partial") }],
        metadata: { continue: "next" },
      });
    }
    if (
      pathname.endsWith("/events") ||
      pathname === base ||
      pathname.endsWith("/resourcequotas")
    )
      return denied();
    if (pathname.endsWith("/objectbucketclaims"))
      return new Response(null, { status: 404 });
    return rows();
  });
  assert.equal(result.counts["/vms"], null);
  assert.equal(result.counts["/dev-boxes"], null);
  assert.equal(result.counts["/object-storage"], null);
  assert.equal(result.counts["/databases"], 0);
  assert.equal(result.eventState, "forbidden");
  assert.equal(result.quotaState, "forbidden");
  assert.equal(result.healthPartial, true);
  const html = renderProject(result);
  assert.match(html, /Some checks unavailable/);
  assert.match(html, /No access to quotas/);
  assert.match(html, /No access to project events/);
  assert.doesNotMatch(html, /No issues detected|No quota limits set|Namespace details/);
});

void test("without quotas the dashboard sums requests from active pods and volume claims", async () => {
  const result = await projectDashboard(cluster, namespace, async (path) => {
    const { pathname } = url(path);
    if (pathname.endsWith("/pods"))
      return rows(
        ...["Running", "Pending", "Succeeded", "Failed"].map((phase) => ({
          metadata: meta(phase),
          spec: {
            containers: [{ resources: { requests: { cpu: "250m", memory: "512Mi" } } }],
          },
          status: { phase },
        })),
      );
    if (pathname.endsWith("/persistentvolumeclaims"))
      return rows({
        metadata: meta("disk"),
        spec: { resources: { requests: { storage: "30Gi" } } },
        status: { phase: "Bound" },
      });
    return rows();
  });
  assert.deepEqual(result.requests, {
    cpu: "0.5",
    memory: String(2 ** 30),
    storage: String(30 * 2 ** 30),
  });
  assert.match(renderProject(result), /No quota limits set/);
});

void test("a removed namespace never renders as a healthy empty project", async () => {
  await assert.rejects(
    projectDashboard(cluster, namespace, async (path) =>
      path === base ? new Response(null, { status: 404 }) : rows(),
    ),
    (e: unknown) => e instanceof Response && e.status === 404,
  );
});

void test("quota alerts cover every quota and put exhausted limits ahead of warnings", async () => {
  const result = await projectDashboard(cluster, namespace, async (path) => {
    if (path === base)
      return Response.json({
        metadata: { name: namespace, labels: { [VM_ALLOWED_LABEL]: "true" } },
      });
    if (url(path).pathname.endsWith("/resourcequotas"))
      return rows(
        {
          metadata: meta("disks"),
          status: {
            hard: { "requests.storage": "100Gi" },
            used: { "requests.storage": "85Gi" },
          },
        },
        {
          metadata: meta("compute"),
          status: {
            hard: { "requests.cpu": "4", "requests.memory": "2Gi" },
            used: { "requests.cpu": "4" },
          },
        },
      );
    return rows();
  });
  assert.deepEqual(
    result.problems.map((p) => p.title),
    ["CPU quota reached", "Storage quota nearly full"],
  );
  assert.equal(result.problems[0].href, "/namespaces/west/demo");
  const html = renderProject(result);
  assert.match(html, /aria-label="Resource quota"/);
  assert.match(html, /100% used/);
});
