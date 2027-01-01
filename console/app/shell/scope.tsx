import { createContext, useContext, type ComponentPropsWithRef } from "react";
import { Link, type Location, type Params } from "react-router";
import { ALL_CLUSTERS, DEFAULT_LIST_CLUSTER, getSearchParam } from "~/lib/search-params";

export type Scope = { cluster: string; namespace: string | null };
export const ScopeContext = createContext<Scope | null>(null);

const regional = new Set([
  "/images",
  "/instancetypes",
  "/namespaces",
  "/transit-gateways",
  "/fleet",
]);
const globalPages = new Set(["/", "/dashboard", "/me", "/ssh-keys"]);
const projectPages = new Set([
  "/vms",
  "/dev-boxes",
  "/clusters",
  "/datavolumes",
  "/databases",
  "/caches",
  "/object-storage",
  "/http-routes",
  "/load-balancers",
  "/topology",
  "/vpcs",
  "/routers",
  "/floating-ips",
  "/port-forwards",
]);

export function servicePath(pathname: string) {
  return "/" + pathname.split("/")[1];
}

export function catalogRegion(cluster: string) {
  return cluster === "prod-sjc1" ? "prod" : cluster === "homelab" ? cluster : "all";
}

// Resource identity always wins over query strings. Home uses region/project
// because its legacy cluster/namespace bookmarks still open the VM list.
export function currentScope(
  { pathname, search }: Pick<Location, "pathname" | "search">,
  params: Params,
  ids: string[],
): Scope {
  const service = servicePath(pathname);
  const query = new URLSearchParams(search);
  const get = (k: string) => getSearchParam(query, k);
  const fallback =
    service === "/fleet" ||
    service === "/topology" ||
    pathname === service + "/create" ||
    !ids.includes(DEFAULT_LIST_CLUSTER)
      ? ALL_CLUSTERS
      : DEFAULT_LIST_CLUSTER;
  let cluster =
    params.cluster ?? get(globalPages.has(service) ? "region" : "cluster") ?? fallback;
  if (service === "/apps") {
    const region = get("region") ?? "prod";
    cluster = region === "prod" ? "prod-sjc1" : region === "all" ? ALL_CLUSTERS : region;
    if (!ids.includes(cluster)) cluster = get("cluster") ?? ALL_CLUSTERS;
  }
  const namespace =
    params.namespace ??
    (service === "/namespaces" ? params.name : null) ??
    get(projectPages.has(service) ? "namespace" : "project");
  return { cluster, namespace };
}

export function scopedHref(to: string, scope: Scope) {
  const [path, search] = to.split("?");
  const service = servicePath(path);
  const create = path === service + "/create";
  const query = new URLSearchParams(search);
  const { cluster, namespace } = scope;
  const all = cluster === ALL_CLUSTERS;
  if (path !== service && !create) {
    // Regional details (for example a golden image) have no project of
    // their own. Keep it available for actions like Launch VM.
    if (
      !namespace ||
      !regional.has(service) ||
      service === "/namespaces" ||
      !path.startsWith(service + "/" + encodeURIComponent(cluster) + "/")
    )
      return to;
  } else if (globalPages.has(service)) {
    query.set("region", cluster);
  } else if (service === "/apps") {
    const region = catalogRegion(cluster);
    query.set("region", region);
    if (!all && region === "all") query.set("cluster", cluster);
  } else if (regional.has(service) || projectPages.has(service)) {
    // Never propagate a wildcard as a creation target or alter explicit deep links.
    const explicit = getSearchParam(query, "cluster");
    if (explicit && explicit !== cluster) return to;
    if (!all || (!create && service !== "/fleet" && service !== "/topology"))
      query.set("cluster", cluster);
  } else return to;
  if (namespace && !(create && all)) {
    const key = projectPages.has(service) ? "namespace" : "project";
    if (!query.has(key)) query.set(key, namespace);
  }
  return query.size ? path + "?" + query : path;
}

// Switching from a specific resource opens its inventory, never an unrelated
// resource of the same name. Retain the user's other filters on list pages.
export function switchScope(
  { pathname, search }: Pick<Location, "pathname" | "search">,
  next: Scope,
) {
  const service = servicePath(pathname);
  if (pathname === service + "/create") {
    return scopedHref(pathname, next);
  }
  if (pathname !== service && pathname !== service + "/")
    return scopedHref(service, next);
  const query = new URLSearchParams(search);
  if (
    service === "/apps" &&
    next.cluster === "homelab" &&
    query.get("region") !== "homelab"
  )
    query.delete("access");
  for (const key of ["cluster", "namespace", "region", "project"]) query.delete(key);
  return scopedHref(service + "?" + query, next);
}

export function ScopedLink({ to, ...props }: ComponentPropsWithRef<typeof Link>) {
  const scope = useContext(ScopeContext);
  return (
    <Link {...props} to={scope && typeof to === "string" ? scopedHref(to, scope) : to} />
  );
}

// Never choose a different region silently when placement was explicit.
export function usePlacement(options: { id: string }[], fallback = "") {
  const scope = useContext(ScopeContext);
  if (!scope || scope.cluster === ALL_CLUSTERS)
    return { cluster: fallback, namespace: "" };
  const cluster = options.some((o) => o.id === scope.cluster) ? scope.cluster : "";
  return { cluster, namespace: cluster ? (scope.namespace ?? "") : "" };
}

// A project is a namespace in a particular cluster. Equal names in different
// regions must remain distinct so a launch always has a concrete target.
export function projectChoices(scope: Scope, items: { cluster: string; name: string }[]) {
  const projects = new Map<string, { cluster: string; namespace: string }>();
  const add = (cluster: string, namespace: string) => {
    if (scope.cluster === ALL_CLUSTERS || scope.cluster === cluster)
      projects.set(cluster + "/" + namespace, { cluster, namespace });
  };
  if (scope.namespace) add(scope.cluster, scope.namespace);
  for (const { cluster, name } of items) add(cluster, name);
  return [...projects.values()].sort(
    (a, b) =>
      a.namespace.localeCompare(b.namespace) || a.cluster.localeCompare(b.cluster),
  );
}
