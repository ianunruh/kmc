import assert from "node:assert/strict";
import test from "node:test";
import { catalog } from "~/apps/catalog.server";

function view(search = "") {
  return catalog(new URLSearchParams(search));
}

function apps(search: string) {
  return view(search).groups.flatMap((group) => group.apps);
}

void test("the catalog defaults to public production apps", () => {
  const initial = view();
  assert.equal(initial.region, "prod");
  assert.equal(initial.access, "public");
  assert.equal(initial.groupBy, "category");
  assert.deepEqual(initial, view("access=public"));
  assert.ok(apps("").every((app) => app.region === "prod" && app.access === "public"));
  assert.deepEqual(view("group=bad&region=bad&access=bad&sso=bad"), initial);
});

void test("Homelab defaults to All access without overriding an explicit filter", () => {
  const homelab = view("region=homelab");
  assert.equal(homelab.access, "all");
  assert.ok(homelab.count > 0);
  assert.deepEqual(homelab, view("region=homelab&access=all"));
  assert.equal(view("region=homelab&access=vpn").access, "vpn");
  assert.equal(view("region=all").access, "public");
});

void test("All access restores VPN apps and leads with Media and Platform", () => {
  const all = view("access=all");
  assert.equal(all.count, view().count + view("access=vpn").count);
  assert.deepEqual(
    all.groups.slice(0, 2).map((group) => group.key),
    ["Media", "Platform"],
  );
});

void test("every destination is distinct and appears once in each grouping", () => {
  const byRegion = view("region=all&access=all&group=region");
  assert.deepEqual(
    byRegion.groups.map((group) => group.key),
    ["prod", "homelab"],
  );
  for (const { key, apps } of byRegion.groups) {
    assert.ok(apps.every((app) => app.region === key));
  }
  const all = apps("region=all&access=all&group=none");
  const names = all.map((app) => app.name);
  assert.deepEqual(
    names,
    [...names].sort((a, b) => a.localeCompare(b, "en")),
  );
  const urls = all.map((app) => new URL(app.url).href);
  assert.equal(new Set(urls).size, all.length);
  for (const group of ["region", "category"]) {
    const grouped = apps(`region=all&access=all&group=${group}`);
    assert.deepEqual(grouped.map((app) => new URL(app.url).href).sort(), urls.sort());
  }
});

void test("public access only includes public production endpoints", () => {
  const publicApps = apps("region=all&access=public&group=none");
  assert.deepEqual(
    publicApps.map((app) => app.name),
    ["Bazarr", "NZBGet", "Ombi", "Plex", "Plex Portal", "Radarr", "Sonarr"],
  );
  assert.ok(publicApps.every((app) => app.region === "prod"));
  assert.deepEqual(view("region=homelab&access=public").groups, []);
  assert.equal(
    publicApps.find((app) => app.name === "Plex")?.url,
    "https://plex.kcloud.io:32400/web/",
  );
});

void test("VPN access and SSO are independent in both regions", () => {
  for (const region of ["prod", "homelab"]) {
    const github = apps(`region=${region}&access=vpn&sso=github`);
    for (const name of ["Alertmanager", "Calico", "Prometheus", "Infisical", "Grafana"]) {
      assert.ok(
        github.some((app) => app.name === name),
        `${name} in ${region}`,
      );
    }
    const local = apps(`region=${region}&access=vpn&sso=none`);
    for (const name of ["GitLab", "Scrutiny", "Ceph", "Infrascope"]) {
      assert.ok(
        local.some((app) => app.name === name),
        `${name} in ${region}`,
      );
    }
  }
  assert.deepEqual(
    apps("access=vpn&sso=plex").map((app) => app.name),
    ["Tautulli"],
  );
});

void test("search combines with filters and drops empty groups", () => {
  const result = view("region=all&q=PrOmEtHeUs&sso=github&access=vpn");
  assert.equal(result.count, 2);
  assert.deepEqual(
    result.groups.map((group) => group.key),
    ["Infrastructure"],
  );
  assert.deepEqual(
    apps("region=all&access=all&q=gitlab.kcloud.zone").map((app) => app.region),
    ["homelab"],
  );
  assert.equal(view("q=subtitles&access=public").count, 1);
  assert.equal(view("q=prometheus&access=public").count, 0);
});
