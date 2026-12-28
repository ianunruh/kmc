import { matchesQuery } from "~/lib/use-list-filters";

// Keep the destinations in the authenticated loader. Network reachability and
// sign-in are independent, even for apps behind the same Gateway.
const regions = ["prod", "homelab"] as const;
const categories = ["Media", "Platform", "Infrastructure", "Media Admin"] as const;
type Region = (typeof regions)[number];
type Category = (typeof categories)[number];

type Destination = {
  url: `https://${string}`;
  access: "public" | "vpn";
  sso?: "github" | "plex";
};

type Application = {
  name: string;
  description: string;
  category: Category;
  prod?: Destination;
  homelab?: Destination;
};

const applications = [
  {
    name: "Plex Portal",
    description: "Read Plex updates and report issues",
    category: "Media",
    prod: { url: "https://portal.kcloud.io", access: "public", sso: "plex" },
  },
  {
    name: "Ombi",
    description: "Request movies and TV shows",
    category: "Media",
    prod: { url: "https://ombi.kcloud.io", access: "public", sso: "plex" },
  },
  {
    name: "Plex",
    description: "Watch movies and TV shows",
    category: "Media",
    prod: { url: "https://plex.kcloud.io:32400/web/", access: "public", sso: "plex" },
  },
  {
    name: "GitLab",
    description: "Host code and review changes",
    category: "Platform",
    prod: { url: "https://gitlab.kcloud.io", access: "vpn" },
    homelab: { url: "https://gitlab.kcloud.zone", access: "vpn" },
  },
  {
    name: "Pyroscope",
    description: "Explore application profiles",
    category: "Platform",
    homelab: { url: "https://pyroscope.k8s.kcloud.zone", access: "vpn", sso: "github" },
  },
  {
    name: "Slipramp",
    description: "Run deployments and automation",
    category: "Platform",
    prod: { url: "https://slipramp.k8s.kcloud.io", access: "vpn", sso: "github" },
  },
  {
    name: "Alertmanager",
    description: "Review and silence alerts",
    category: "Infrastructure",
    prod: { url: "https://alertmanager.k8s.kcloud.io", access: "vpn", sso: "github" },
    homelab: {
      url: "https://alertmanager.k8s.kcloud.zone",
      access: "vpn",
      sso: "github",
    },
  },
  {
    name: "Argo CD",
    description: "Manage Kubernetes deployments",
    category: "Infrastructure",
    prod: { url: "https://argocd.k8s.kcloud.io", access: "vpn", sso: "github" },
    homelab: { url: "https://argocd.k8s.kcloud.zone", access: "vpn", sso: "github" },
  },
  {
    name: "Calico",
    description: "Inspect Kubernetes network traffic",
    category: "Infrastructure",
    prod: { url: "https://calico.k8s.kcloud.io", access: "vpn", sso: "github" },
    homelab: { url: "https://calico.k8s.kcloud.zone", access: "vpn", sso: "github" },
  },
  {
    name: "Ceph",
    description: "Manage storage pools and health",
    category: "Infrastructure",
    prod: { url: "https://ceph.k8s.kcloud.io", access: "vpn" },
    homelab: { url: "https://ceph.k8s.kcloud.zone", access: "vpn" },
  },
  {
    name: "Grafana",
    description: "View dashboards and explore metrics",
    category: "Infrastructure",
    prod: { url: "https://grafana.k8s.kcloud.io", access: "vpn", sso: "github" },
    homelab: { url: "https://grafana.k8s.kcloud.zone", access: "vpn", sso: "github" },
  },
  {
    name: "Infisical",
    description: "Manage secrets and credentials",
    category: "Infrastructure",
    prod: { url: "https://infisical.k8s.kcloud.io", access: "vpn", sso: "github" },
    homelab: { url: "https://infisical.k8s.kcloud.zone", access: "vpn", sso: "github" },
  },
  {
    name: "Infrascope",
    description: "Explore infrastructure dependencies",
    category: "Infrastructure",
    prod: { url: "https://infrascope.k8s.kcloud.io", access: "vpn" },
    homelab: { url: "https://infrascope.k8s.kcloud.zone", access: "vpn" },
  },
  {
    name: "Kargo",
    description: "Promote application releases",
    category: "Infrastructure",
    prod: { url: "https://kargo.k8s.kcloud.io", access: "vpn", sso: "github" },
  },
  {
    name: "Kiali",
    description: "Inspect Istio service mesh traffic",
    category: "Infrastructure",
    prod: { url: "https://kiali.k8s.kcloud.io", access: "vpn", sso: "github" },
    homelab: { url: "https://kiali.k8s.kcloud.zone", access: "vpn", sso: "github" },
  },
  {
    name: "NetBox",
    description: "Track devices and IP addresses",
    category: "Infrastructure",
    prod: { url: "https://netbox.k8s.kcloud.io", access: "vpn" },
  },
  {
    name: "Policy Reporter",
    description: "Review Kubernetes policy violations",
    category: "Infrastructure",
    prod: { url: "https://policy-reporter.k8s.kcloud.io", access: "vpn", sso: "github" },
  },
  {
    name: "Prometheus",
    description: "Query metrics and inspect targets",
    category: "Infrastructure",
    prod: { url: "https://prometheus.k8s.kcloud.io", access: "vpn", sso: "github" },
    homelab: { url: "https://prometheus.k8s.kcloud.zone", access: "vpn", sso: "github" },
  },
  {
    name: "Scrutiny",
    description: "Check disk health and SMART data",
    category: "Infrastructure",
    prod: { url: "https://scrutiny.k8s.kcloud.io", access: "vpn" },
    homelab: { url: "https://scrutiny.k8s.kcloud.zone", access: "vpn" },
  },
  {
    name: "Bazarr",
    description: "Find and manage subtitles",
    category: "Media Admin",
    prod: { url: "https://bazarr.kcloud.io", access: "public", sso: "github" },
  },
  {
    name: "NZBGet",
    description: "Manage Usenet downloads",
    category: "Media Admin",
    prod: { url: "https://nzbget.kcloud.io", access: "public", sso: "github" },
  },
  {
    name: "Radarr",
    description: "Manage the movie library",
    category: "Media Admin",
    prod: { url: "https://radarr.kcloud.io", access: "public", sso: "github" },
  },
  {
    name: "Sonarr",
    description: "Manage the TV library",
    category: "Media Admin",
    prod: { url: "https://sonarr.kcloud.io", access: "public", sso: "github" },
  },
  {
    name: "Tautulli",
    description: "Analyze Plex viewing history",
    category: "Media Admin",
    prod: { url: "https://tautulli.k8s.kcloud.io", access: "vpn", sso: "plex" },
  },
] as const satisfies Application[];

export type CatalogApp = Destination & {
  name: (typeof applications)[number]["name"];
  description: string;
  category: Category;
  region: Region;
};

const apps: CatalogApp[] = [];
for (const app of applications) {
  const { name, description, category } = app;
  const destinations: Application = app;
  for (const region of regions) {
    const destination = destinations[region];
    if (destination) apps.push({ name, description, category, region, ...destination });
  }
}
apps.sort((a, b) => a.name.localeCompare(b.name, "en"));

function choice<T extends string>(
  value: string | null,
  options: readonly T[],
  fallback = options[0],
) {
  return options.find((option) => option === value) ?? fallback;
}

export function catalog(params: URLSearchParams) {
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

  return { region, access, sso, groupBy, groups, count: filtered.length } as const;
}
