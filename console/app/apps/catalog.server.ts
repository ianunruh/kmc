import { readFile } from "node:fs/promises";
import { parse as parseYaml } from "yaml";
import { matchesQuery } from "~/lib/use-list-filters";

const regions = ["prod", "homelab"] as const;

export type CatalogApp = {
  name: string;
  description: string;
  category: string;
  icon: string;
  color: string;
  region: (typeof regions)[number];
  url: string;
  access: "public" | "vpn";
  sso?: "github" | "plex";
};

function fields(value: unknown, path: string, allowed: string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${path} must be a mapping`);
  }
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new Error(`Unknown field ${path}.${key}`);
  }
  return value as Record<string, unknown>;
}

function requiredString(value: unknown, path: string) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${path} must be a nonempty string`);
  }
  return value.trim();
}

function webUrl(value: unknown, path: string) {
  const url = requiredString(value, path);
  if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) {
    throw new Error(`${path} must be an HTTP or HTTPS URL`);
  }
  const parsed = new URL(url);
  if (parsed.username || parsed.password) {
    throw new Error(`${path} must not contain credentials`);
  }
  return url;
}

export function parseCatalog(source: string) {
  const doc = fields(
    parseYaml(source, { maxAliasCount: 0, prettyErrors: false }),
    "catalog",
    ["statusUrl", "apps"],
  );
  const statusUrl =
    doc.statusUrl === undefined ? undefined : webUrl(doc.statusUrl, "statusUrl");
  if (!Array.isArray(doc.apps)) throw new Error("apps must be a list");

  const apps: CatalogApp[] = [];
  const categories = new Set<string>();
  const urls = new Set<string>();
  for (const [index, raw] of doc.apps.entries()) {
    const path = `apps[${index}]`;
    const app = fields(raw, path, [
      "name",
      "description",
      "category",
      "icon",
      "color",
      ...regions,
    ]);
    const name = requiredString(app.name, `${path}.name`);
    const description = requiredString(app.description, `${path}.description`);
    const category = requiredString(app.category, `${path}.category`);
    const icon =
      app.icon === undefined ? "world" : requiredString(app.icon, `${path}.icon`);
    const color =
      app.color === undefined ? "accent" : requiredString(app.color, `${path}.color`);
    if (!/^[a-z]+$/.test(color)) throw new Error(`${path}.color must be a color name`);
    categories.add(category);

    if (app.prod === undefined && app.homelab === undefined) {
      throw new Error(`${path} needs a prod or homelab destination`);
    }
    for (const region of regions) {
      if (app[region] === undefined) continue;
      const dest = `${path}.${region}`;
      const {
        url: rawUrl,
        access,
        sso,
      } = fields(app[region], dest, ["url", "access", "sso"]);
      const url = webUrl(rawUrl, `${dest}.url`);
      const href = new URL(url).href;
      if (urls.has(href)) throw new Error(`${dest}.url duplicates another destination`);
      urls.add(href);
      if (access !== "public" && access !== "vpn") {
        throw new Error(`${dest}.access must be public or vpn`);
      }
      if (sso !== undefined && sso !== "github" && sso !== "plex") {
        throw new Error(`${dest}.sso must be github or plex when set`);
      }
      apps.push({ name, description, category, icon, color, region, url, access, sso });
    }
  }
  apps.sort((a, b) => a.name.localeCompare(b.name, "en"));
  return { apps, categories: [...categories], statusUrl };
}

type Catalog = ReturnType<typeof parseCatalog>;
let cached: { source: string; catalog: Catalog } | undefined;

export async function loadCatalog() {
  const path = process.env.KMC_APP_CATALOG_CONFIG ?? "config/app-catalog.yaml";
  // Reopen the path for each request so projected ConfigMap replacements are visible.
  const source = await readFile(path, "utf8");
  if (cached?.source !== source) cached = { source, catalog: parseCatalog(source) };
  return cached.catalog;
}

function choice<T extends string>(
  value: string | null,
  options: readonly T[],
  fallback = options[0],
) {
  return options.find((option) => option === value) ?? fallback;
}

export function catalog(
  params: URLSearchParams,
  { apps, categories, statusUrl }: Catalog,
) {
  const groupBy = choice(params.get("group"), ["category", "region", "none"]);
  const region = choice(params.get("region"), [...regions, "all"]);
  const access = choice(
    params.get("access"),
    ["public", "all", "vpn"],
    region === "homelab" ? "all" : "public",
  );
  const sso = choice(params.get("sso"), ["all", "github", "plex", "none"]);
  const query = params.get("q") ?? "";

  const filtered = apps.filter(
    (app) =>
      (region === "all" || app.region === region) &&
      (access === "all" || app.access === access) &&
      (sso === "all" || (app.sso ?? "none") === sso) &&
      matchesQuery(query, [app.name, app.description, app.category, app.url]),
  );
  const keys =
    groupBy === "category" ? categories : groupBy === "region" ? regions : ["All apps"];
  const groups = keys
    .map((key) => ({
      key,
      apps: filtered.filter((app) => groupBy === "none" || app[groupBy] === key),
    }))
    .filter((group) => group.apps.length > 0);

  return {
    statusUrl,
    region,
    access,
    sso,
    groupBy,
    groups,
    count: filtered.length,
  } as const;
}
