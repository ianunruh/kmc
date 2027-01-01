import assert from "node:assert/strict";
import test from "node:test";
import { currentScope, projectChoices, scopedHref, switchScope } from "~/shell/scope";
import { actions, navigationSections, services } from "~/shell/navigation";
import type { AppShortcut } from "~/apps/shortcuts";
import { searchApps, searchResources, resourceHref } from "~/shell/search";
import { searchCluster } from "~/shell/search.server";
import { paths } from "~/fleet/inventory.server";
import {
  KMC_BACKEND_LABEL_SELECTOR,
  KMC_HTTP_ROUTE_LABEL_SELECTOR,
} from "~/lib/k8s/constants";
import { IPAM_ANNOTATION_IPV4 } from "~/lib/ipam/constants";
import { getImageNamespace } from "~/lib/k8s/image-catalog.server";

const scope = { cluster: "homelab", namespace: "sandbox" };
const all = { cluster: "*", namespace: null };
const ids = ["prod-sjc1", "homelab"];
const loc = (path: string) => new URL(path, "https://kmc.example");
const from = (to: string) => currentScope(loc(to), {}, ids);

void test("pins resolve only live catalog destinations and keep both regional versions distinct", () => {
  const prod: AppShortcut = {
    name: "Metrics",
    region: "prod",
    url: "https://metrics.example",
    icon: "chart-bar",
    access: "public",
  };
  const lab: AppShortcut = {
    ...prod,
    region: "homelab",
    url: "https://lab.example",
    access: "vpn",
  };
  const pins = ["/vms", prod.url, lab.url, "https://unlisted.example"];
  assert.deepEqual(searchApps([prod, lab], "metrics", scope, [prod.url]), [lab, prod]);
  assert.deepEqual(searchApps([prod, lab], "metrics prod", scope, pins), [prod]);
  assert.deepEqual(searchApps([prod, lab], "", scope, [prod.url]), [prod]);
  const sections = navigationSections(pins, [prod, lab]);
  const pinned = sections.find((s) => s.label === "Pinned")!.items;
  assert.deepEqual(
    pinned.map((item) => item.to),
    ["/vms", prod.url, lab.url],
  );
  assert.equal(sections.flatMap((s) => s.items).filter((i) => i.to === "/vms").length, 1);
  assert.deepEqual(
    navigationSections(pins, [lab])
      .find((s) => s.label === "Pinned")!
      .items.map((i) => i.to),
    ["/vms", lab.url],
  );
  assert.ok(!navigationSections([prod.url], []).some((s) => s.label === "Pinned"));
});

void test("scope round trips through navigation, including Home, Fleet, Apps and creation", () => {
  for (const { to } of [...services, ...actions]) {
    assert.deepEqual(from(scopedHref(to, scope)), scope, to);
    assert.deepEqual(from(scopedHref(to, all)), all, to);
  }
  assert.equal(scopedHref("/", scope), "/?region=homelab&project=sandbox");
  assert.equal(
    scopedHref("/dashboard", scope),
    "/dashboard?region=homelab&project=sandbox",
  );
  assert.equal(
    switchScope(loc("/dashboard?region=homelab&project=sandbox"), all),
    "/dashboard?region=*",
  );
  assert.equal(
    switchScope(loc("/?region=homelab"), scope),
    "/?region=homelab&project=sandbox",
  );
  assert.equal(
    scopedHref("/vms/create", scope),
    "/vms/create?cluster=homelab&namespace=sandbox",
  );
  assert.equal(scopedHref("/vms/create", all), "/vms/create");
  assert.equal(scopedHref("/vms", all), "/vms?cluster=*");
  assert.equal(scopedHref("/topology", all), "/topology");
  assert.equal(scopedHref("/fleet?view=wan", all), "/fleet?view=wan");
  assert.equal(scopedHref("/images", scope), "/images?cluster=homelab&project=sandbox");
  assert.equal(
    scopedHref("/images/homelab/ubuntu/events", scope),
    "/images/homelab/ubuntu/events?project=sandbox",
  );
  assert.equal(scopedHref("/images/prod-sjc1/ubuntu", scope), "/images/prod-sjc1/ubuntu");
  assert.equal(
    scopedHref("/vms/create?cluster=homelab&image=ubuntu", scope),
    "/vms/create?cluster=homelab&image=ubuntu&namespace=sandbox",
  );
  assert.equal(scopedHref("/apps", scope), "/apps?region=homelab&project=sandbox");
  assert.equal(from("/vms").cluster, "prod-sjc1");
  assert.deepEqual(currentScope(loc("/vms"), {}, ["lab"]), all);
  assert.deepEqual(from("/vms?cluster=homelab&namespace=sandbox"), scope);
  assert.deepEqual(from("/fleet?namespace=drilldown"), all);
});

void test("scope changes preserve list state, reset creation dependencies and never retarget a resource", () => {
  assert.equal(
    switchScope(loc("/apps?region=prod&access=public"), scope),
    "/apps?region=homelab&project=sandbox",
  );
  assert.equal(
    switchScope(loc("/apps?region=homelab&access=vpn"), scope),
    "/apps?access=vpn&region=homelab&project=sandbox",
  );
  const filters = "?q=vm+one&owner=alex&cluster=prod-sjc1&namespace=x";
  assert.equal(
    switchScope(loc("/vms" + filters), scope),
    "/vms?q=vm+one&owner=alex&cluster=homelab&namespace=sandbox",
  );
  assert.equal(
    switchScope(loc("/vms/create?image=old&namespace=x"), scope),
    "/vms/create?cluster=homelab&namespace=sandbox",
  );
  assert.equal(
    switchScope(loc("/vms/prod-sjc1/x/vm/storage"), scope),
    "/vms?cluster=homelab&namespace=sandbox",
  );
  assert.deepEqual(
    currentScope(
      loc("/vms/homelab/sandbox/demo?cluster=prod-sjc1"),
      { ...scope, name: "demo" },
      ids,
    ),
    scope,
  );
  assert.deepEqual(
    currentScope(
      loc("/namespaces/homelab/sandbox"),
      { cluster: "homelab", name: "sandbox" },
      ids,
    ),
    scope,
  );
  const other = "/vms/create?cluster=prod-sjc1&namespace=other&image=a";
  assert.equal(scopedHref(other, scope), other);
  assert.equal(scopedHref("/vms/homelab/team/my-vm", scope), "/vms/homelab/team/my-vm");
  assert.equal(
    scopedHref("/floating-ips/create?mode=reserve", scope),
    "/floating-ips/create?mode=reserve&cluster=homelab&namespace=sandbox",
  );
});

void test("same-name projects stay distinct across regions and deduplicate within a region", () => {
  const items = [
    { cluster: "prod-sjc1", name: "sandbox" },
    { cluster: "homelab", name: "sandbox" },
    { cluster: "homelab", name: "sandbox" },
  ];
  assert.deepEqual(projectChoices(all, items), [
    scope,
    { cluster: "prod-sjc1", namespace: "sandbox" },
  ]);
  assert.deepEqual(projectChoices(scope, items), [scope]);
  assert.deepEqual(projectChoices(scope, []), [scope]);
});

void test("search projects only permitted identities, IPs and names, tolerates partial visibility and paginates", async () => {
  const metadata = { namespace: "sandbox", name: "worker" };
  const seen: string[] = [];
  const { items, partial } = await searchCluster("homelab", async (path) => {
    const { pathname, searchParams } = loc(path);
    seen.push(pathname);
    const rows = (...items: unknown[]) => Response.json({ items });
    switch (pathname) {
      case paths.VMs:
        if (searchParams.has("continue")) {
          assert.equal(searchParams.get("continue"), "2/+");
          return rows({ metadata: { ...metadata, name: "worker-2" } });
        }
        return Response.json({
          items: [
            {
              metadata: {
                ...metadata,
                annotations: {
                  [IPAM_ANNOTATION_IPV4]: "10.0.0.2/24,10.0.1.2/24",
                  private: "hidden",
                },
              },
              spec: { template: { private: "hidden" } },
            },
          ],
          metadata: { continue: "2/+" },
        });
      case paths.VPCs:
        return rows({
          metadata: { ...metadata, name: "west" },
          spec: { cidr: "10.0.0.0/24" },
        });
      case paths.Addresses:
        return rows({
          metadata,
          spec: {
            address: "10.0.0.2",
            poolRef: { kind: "VPC", name: "west" },
            claimRef: { kind: "VirtualMachine", name: "worker" },
          },
        });
      case paths.HTTPRoutes:
        return rows({ metadata, spec: { hostnames: ["app.example.test"] } });
      case paths.Services:
        return rows({ metadata, spec: { type: "ClusterIP" } });
      case paths.Volumes:
        return rows({ metadata: { name: "ubuntu", namespace: getImageNamespace() } });
      case paths.Databases:
        return new Response(null, { status: 403 });
      default:
        if (pathname.endsWith("/vmdnsbindings"))
          return rows(
            { metadata: { name: "worker.example.test" }, spec: { vmRef: metadata } },
            {
              metadata: { name: "hidden" },
              spec: { vmRef: { name: "invisible", namespace: "sandbox" } },
            },
          );
        return new Response(null, { status: 404 });
    }
  });
  assert.equal(partial, true);
  assert.equal(seen.filter((s) => s === paths.VMs).length, 2);
  assert.doesNotMatch(JSON.stringify(items), /hidden|invisible|ClusterIP/);
  const find = (term: string) =>
    searchResources(items, term, scope).map((r) => resourceHref(r.item));
  assert.deepEqual(find("10.0.0.2"), [
    "/vpcs/homelab/sandbox/west",
    "/vms/homelab/sandbox/worker",
  ]);
  assert.deepEqual(find("worker.EXAMPLE.test"), ["/vms/homelab/sandbox/worker"]);
  assert.deepEqual(find("10.0.1.2"), ["/vms/homelab/sandbox/worker"]);
  assert.deepEqual(find("APP.example.test"), ["/http-routes/homelab/sandbox/worker"]);
  assert.deepEqual(find("worker-2 sandbox"), ["/vms/homelab/sandbox/worker-2"]);
  assert.deepEqual(find("vm worker-2"), ["/vms/homelab/sandbox/worker-2"]);
  assert.deepEqual(find("ubuntu"), ["/images/homelab/ubuntu"]);
  assert.deepEqual(find("missing"), []);
});

void test("search restricts managed network inventories and ranks exact matches in the active project first", async () => {
  const selectors = new Map<string, string | null>();
  const { items, partial } = await searchCluster("homelab", async (path) => {
    const url = loc(path);
    selectors.set(url.pathname, url.searchParams.get("labelSelector"));
    return Response.json({
      items:
        url.pathname === paths.Databases
          ? ["other", "sandbox"].map((namespace) => ({
              metadata: { name: "orders", namespace },
            }))
          : [],
    });
  });
  assert.equal(partial, false);
  assert.equal(selectors.get(paths.Services), KMC_BACKEND_LABEL_SELECTOR);
  assert.equal(selectors.get(paths.HTTPRoutes), KMC_HTTP_ROUTE_LABEL_SELECTOR);
  const results = searchResources(
    [...items, { ...items[0], cluster: "prod-sjc1" }],
    "orders postgres",
    scope,
  );
  assert.deepEqual(
    results.map((r) => resourceHref(r.item)),
    [
      "/databases/homelab/sandbox/orders",
      "/databases/homelab/other/orders",
      "/databases/prod-sjc1/other/orders",
    ],
  );
});
