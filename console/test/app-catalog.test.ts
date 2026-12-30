import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { catalog, loadCatalog, parseCatalog } from "~/apps/catalog.server";

const source = readFileSync(
  new URL("../config/app-catalog.example.yaml", import.meta.url),
  "utf8",
);
const config = parseCatalog(source);

function view(search = "") {
  return catalog(new URLSearchParams(search), config);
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

void test("All access restores VPN apps and follows category order in the file", () => {
  const all = view("access=all");
  assert.equal(all.count, view().count + view("access=vpn").count);
  assert.deepEqual(
    view("region=all&access=all").groups.map((group) => group.key),
    ["Media", "Monitoring", "Research"],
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
    ["Archive", "Video"],
  );
  assert.ok(publicApps.every((app) => app.region === "prod"));
  assert.deepEqual(view("region=homelab&access=public").groups, []);
  assert.equal(
    publicApps.find((app) => app.name === "Video")?.url,
    "https://video.example.com:32400/web/",
  );
});

void test("VPN access and SSO are independent in both regions", () => {
  for (const region of ["prod", "homelab"]) {
    const github = apps(`region=${region}&access=vpn&sso=github`);
    assert.deepEqual(
      github.map((app) => app.name),
      ["Metrics"],
    );
    const local = apps(`region=${region}&access=all&sso=none`);
    assert.equal(
      local.find((app) => app.name === "Archive")?.access,
      region === "prod" ? "public" : "vpn",
    );
  }
  assert.deepEqual(
    apps("access=public&sso=plex").map((app) => app.name),
    ["Video"],
  );
});

void test("search combines with filters and drops empty groups", () => {
  const result = view("region=all&q=MeTRiCs&sso=github&access=vpn");
  assert.equal(result.count, 2);
  assert.deepEqual(
    result.groups.map((group) => group.key),
    ["Monitoring"],
  );
  assert.deepEqual(
    apps("region=all&access=all&q=metrics.home.example.com").map((app) => app.region),
    ["homelab"],
  );
  assert.equal(view("q=movies&access=public").count, 1);
  assert.equal(view("q=metrics&access=public").count, 0);
});

void test("new entries can omit presentation fields and use new categories", () => {
  assert.equal(view().statusUrl, "https://status.example.com");
  const [archive, video] = apps("");
  assert.deepEqual([archive.icon, archive.color], ["world", "accent"]);
  assert.deepEqual([video.icon, video.color], ["player-play", "yellow"]);
  const empty = catalog(new URLSearchParams(), parseCatalog("apps: []"));
  assert.equal(empty.statusUrl, undefined);
  assert.equal(empty.count, 0);
});

void test("HTTP and HTTPS work independently of network access and region", () => {
  const mixed = parseCatalog(
    source
      .replace("https://status", "http://status")
      .replace("https://video", "http://video")
      .replace(
        "https://lab.home.example.com",
        "http://lab.home.example.com:5240/MAAS/r/",
      ),
  );
  assert.equal(mixed.statusUrl, "http://status.example.com");
  const video = catalog(new URLSearchParams("q=video"), mixed);
  assert.equal(video.groups[0].apps[0].url, "http://video.example.com:32400/web/");
  const lab = catalog(new URLSearchParams("region=homelab&access=vpn&q=maas"), mixed);
  assert.equal(lab.groups[0].apps[0].url, "http://lab.home.example.com:5240/MAAS/r/");
});

void test("rejects unsafe links, ambiguous destinations and malformed entries", () => {
  assert.throws(() => parseCatalog("apps: {}"), /apps must be a list/);
  assert.throws(() => parseCatalog("apps: ["), /YAML|sequence/i);
  assert.throws(
    () => parseCatalog(source.replace("https://status.example.com", "javascript:bad")),
    /statusUrl/,
  );
  for (const url of ["javascript:bad", "file:///tmp/example", "//video", "http://"]) {
    assert.throws(
      () => parseCatalog(source.replace("https://video.example.com:32400/web/", url)),
      /prod.url/,
    );
  }
  assert.throws(
    () => parseCatalog(source.replace("https://video", "https://user@video")),
    /credentials/,
  );
  assert.throws(
    () =>
      parseCatalog(source.replace("metrics.home.example.com", "metrics.example.com/")),
    /duplicates/,
  );
  assert.throws(
    () => parseCatalog(source.replace("access: public", "access: true")),
    /access/,
  );
  assert.throws(() => parseCatalog(source.replace("sso: plex", "sso: other")), /sso/);
  assert.throws(
    () => parseCatalog(source.replace("prod:", "production:")),
    /Unknown field/,
  );
  assert.throws(() => parseCatalog(source.replace("name: Lab", "name: ''")), /name/);
  assert.throws(() => parseCatalog(source.split("    prod:")[0]), /destination/);
});

void test("reads replacements at the same mount path and recovers from invalid YAML", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kmc-catalog-"));
  const path = join(dir, "app-catalog.yaml");
  const original = process.env.KMC_APP_CATALOG_CONFIG;
  t.after(() => {
    if (original === undefined) delete process.env.KMC_APP_CATALOG_CONFIG;
    else process.env.KMC_APP_CATALOG_CONFIG = original;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.KMC_APP_CATALOG_CONFIG = path;
  await assert.rejects(loadCatalog(), { code: "ENOENT" });
  writeFileSync(path, source);
  assert.deepEqual(await loadCatalog(), config);
  writeFileSync(path + ".new", source.replace("name: Lab", "name: Hub"));
  renameSync(path + ".new", path);
  const updated = await loadCatalog();
  assert.ok(updated.apps.some((app) => app.name === "Hub"));
  assert.ok(!updated.apps.some((app) => app.name === "Lab"));
  writeFileSync(path, "apps: invalid");
  await assert.rejects(loadCatalog(), /apps must be a list/);
  writeFileSync(path, source);
  assert.deepEqual(await loadCatalog(), config);
});
