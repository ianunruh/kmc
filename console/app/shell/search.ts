import { ALL_CLUSTERS } from "~/lib/search-params";
import type { AppShortcut } from "~/apps/shortcuts";
import { catalogRegion, type Scope } from "./scope";

export function searchApps(
  apps: AppShortcut[],
  term: string,
  scope: Scope,
  pins: string[],
) {
  const region = catalogRegion(scope.cluster);
  const score = (app: AppShortcut) =>
    Number(app.name.toLowerCase() === term) * 4 +
    Number(app.region === region) * 2 +
    Number(pins.includes(app.url));
  return apps
    .filter((app) => {
      if (!term) return pins.includes(app.url);
      const fields = [app.name, app.region, app.access, new URL(app.url).hostname];
      return term
        .split(/\s+/)
        .every((word) => fields.some((field) => field.toLowerCase().includes(word)));
    })
    .sort((a, b) => score(b) - score(a));
}

export type SearchResource = {
  service: string;
  cluster: string;
  namespace?: string;
  name: string;
  kind: string;
  aliases: string[];
};

export function resourceHref({
  service,
  cluster,
  namespace,
  name,
}: Pick<SearchResource, "service" | "cluster" | "namespace" | "name">) {
  const parts = namespace ? [cluster, namespace, name] : [cluster, name];
  return service + "/" + parts.map(encodeURIComponent).join("/");
}

export function searchResources(items: SearchResource[], input: string, scope: Scope) {
  const query = input.toLowerCase().trim();
  if (!query) return [];
  const terms = query.split(/\s+/);
  const results = [];
  for (const item of items) {
    const { name, namespace, cluster, kind, aliases } = item;
    const fields = [
      name,
      ...aliases,
      namespace ?? "",
      cluster,
      kind,
      item.service.slice(1).replaceAll("-", " "),
    ].map((s) => s.toLowerCase());
    if (!terms.every((term) => fields.some((s) => s.includes(term)))) continue;
    const exact = fields.slice(0, aliases.length + 1).includes(query);
    const sameRegion = scope.cluster === ALL_CLUSTERS || scope.cluster === cluster;
    const local = sameRegion && (!scope.namespace || scope.namespace === namespace);
    const score =
      (exact ? 8 : name.startsWith(query) ? 4 : name.includes(query) ? 2 : 0) +
      (local ? 1 : sameRegion ? 0.5 : 0);
    results.push({
      item,
      score,
      match: aliases.find((s) => terms.some((term) => s.toLowerCase().includes(term))),
    });
  }
  return results.sort(
    (a, b) =>
      b.score - a.score ||
      a.item.name.localeCompare(b.item.name) ||
      resourceHref(a.item).localeCompare(resourceHref(b.item)),
  );
}
