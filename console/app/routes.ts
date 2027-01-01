import {
  type RouteConfig,
  type RouteConfigEntry,
  index,
  layout,
  route,
} from "@react-router/dev/routes";

// A failed tab leaves the resource header and sibling tabs available. These
// pathless layouts preserve the resource route IDs used by useRouteLoaderData.
function detail(path: string, file: string, tabs: RouteConfigEntry[]) {
  return route(path, file, [
    layout("routes/content.tsx", { id: `${path.split("/")[0]}-tabs` }, tabs),
  ]);
}

const pages = [
  index("routes/home.tsx"),
  route("dashboard", "routes/dashboard.tsx"),
  route("vms", "routes/vms._index.tsx"),
  route("apps", "routes/apps.tsx"),
  route("fleet", "routes/fleet.tsx"),
  route("login", "routes/login.tsx"),
  route("me", "routes/me.tsx"),
  route("ssh-keys", "routes/ssh-keys.tsx"),

  route("dev-boxes", "routes/dev-boxes._index.tsx"),
  route("dev-boxes/create", "routes/dev-boxes.create.tsx"),

  route("clusters", "routes/clusters._index.tsx"),
  detail(
    "clusters/:cluster/:namespace/:name",
    "routes/clusters.$cluster.$namespace.$name.tsx",
    [
      index("routes/clusters.$cluster.$namespace.$name._index.tsx"),
      route("machines", "routes/clusters.$cluster.$namespace.$name.machines.tsx"),
      route("nodes", "routes/clusters.$cluster.$namespace.$name.nodes.tsx"),
      route("workloads", "routes/clusters.$cluster.$namespace.$name.workloads.tsx"),
      route("events", "routes/clusters.$cluster.$namespace.$name.events.tsx"),
      route("yaml", "routes/clusters.$cluster.$namespace.$name.yaml.tsx"),
    ],
  ),

  route("vms/create", "routes/vms.create.tsx"),
  route(
    "vms/:cluster/:namespace/:name/edit",
    "routes/vms.$cluster.$namespace.$name.edit.tsx",
  ),
  route(
    "vms/:cluster/:namespace/:name/console",
    "routes/vms.$cluster.$namespace.$name.console.tsx",
  ),
  route(
    "vms/:cluster/:namespace/:name/terminal",
    "routes/vms.$cluster.$namespace.$name.terminal.tsx",
  ),
  detail("vms/:cluster/:namespace/:name", "routes/vms.$cluster.$namespace.$name.tsx", [
    index("routes/vms.$cluster.$namespace.$name._index.tsx"),
    route("metrics", "routes/vms.$cluster.$namespace.$name.metrics.tsx"),
    route("details", "routes/vms.$cluster.$namespace.$name.details.tsx"),
    route("networking", "routes/vms.$cluster.$namespace.$name.networking.tsx"),
    route("storage", "routes/vms.$cluster.$namespace.$name.storage.tsx"),
    route("recovery", "routes/vms.$cluster.$namespace.$name.recovery.tsx"),
    route("events", "routes/vms.$cluster.$namespace.$name.events.tsx"),
    route("yaml", "routes/vms.$cluster.$namespace.$name.yaml.tsx"),
  ]),

  route("datavolumes", "routes/datavolumes._index.tsx"),
  route("datavolumes/create", "routes/datavolumes.create.tsx"),
  detail(
    "datavolumes/:cluster/:namespace/:name",
    "routes/datavolumes.$cluster.$namespace.$name.tsx",
    [
      index("routes/datavolumes.$cluster.$namespace.$name._index.tsx"),
      route("events", "routes/datavolumes.$cluster.$namespace.$name.events.tsx"),
      route("yaml", "routes/datavolumes.$cluster.$namespace.$name.yaml.tsx"),
    ],
  ),

  route("caches", "routes/caches._index.tsx"),
  route("caches/create", "routes/caches.create.tsx"),
  detail(
    "caches/:cluster/:namespace/:name",
    "routes/caches.$cluster.$namespace.$name.tsx",
    [
      index("routes/caches.$cluster.$namespace.$name._index.tsx"),
      route("access", "routes/caches.$cluster.$namespace.$name.access.tsx"),
      route("events", "routes/caches.$cluster.$namespace.$name.events.tsx"),
      route("yaml", "routes/caches.$cluster.$namespace.$name.yaml.tsx"),
    ],
  ),

  route("databases", "routes/databases._index.tsx"),
  route("databases/create", "routes/databases.create.tsx"),
  route(
    "databases/:cluster/:namespace/:name/terminal",
    "routes/databases.$cluster.$namespace.$name.terminal.tsx",
  ),
  detail(
    "databases/:cluster/:namespace/:name",
    "routes/databases.$cluster.$namespace.$name.tsx",
    [
      index("routes/databases.$cluster.$namespace.$name._index.tsx"),
      route("access", "routes/databases.$cluster.$namespace.$name.access.tsx"),
      route("events", "routes/databases.$cluster.$namespace.$name.events.tsx"),
      route("yaml", "routes/databases.$cluster.$namespace.$name.yaml.tsx"),
    ],
  ),

  route("object-storage", "routes/object-storage._index.tsx"),
  route("object-storage/create", "routes/object-storage.create.tsx"),
  detail(
    "object-storage/:cluster/:namespace/:name",
    "routes/object-storage.$cluster.$namespace.$name.tsx",
    [
      index("routes/object-storage.$cluster.$namespace.$name._index.tsx"),
      route("access", "routes/object-storage.$cluster.$namespace.$name.access.tsx"),
      route("events", "routes/object-storage.$cluster.$namespace.$name.events.tsx"),
      route("yaml", "routes/object-storage.$cluster.$namespace.$name.yaml.tsx"),
    ],
  ),

  route("images", "routes/images._index.tsx"),
  route("images/create", "routes/images.create.tsx"),
  route("images/:cluster/:name/edit", "routes/images.$cluster.$name.edit.tsx"),
  detail("images/:cluster/:name", "routes/images.$cluster.$name.tsx", [
    index("routes/images.$cluster.$name._index.tsx"),
    route("events", "routes/images.$cluster.$name.events.tsx"),
    route("yaml", "routes/images.$cluster.$name.yaml.tsx"),
  ]),

  route("http-routes", "routes/http-routes._index.tsx"),
  route("http-routes/create", "routes/http-routes.create.tsx"),
  route(
    "http-routes/:cluster/:namespace/:name/edit",
    "routes/http-routes.$cluster.$namespace.$name.edit.tsx",
  ),
  detail(
    "http-routes/:cluster/:namespace/:name",
    "routes/http-routes.$cluster.$namespace.$name.tsx",
    [
      index("routes/http-routes.$cluster.$namespace.$name._index.tsx"),
      route("events", "routes/http-routes.$cluster.$namespace.$name.events.tsx"),
      route("yaml", "routes/http-routes.$cluster.$namespace.$name.yaml.tsx"),
    ],
  ),

  route("load-balancers", "routes/load-balancers._index.tsx"),
  route("load-balancers/create", "routes/load-balancers.create.tsx"),
  route(
    "load-balancers/:cluster/:namespace/:name/edit",
    "routes/load-balancers.$cluster.$namespace.$name.edit.tsx",
  ),
  detail(
    "load-balancers/:cluster/:namespace/:name",
    "routes/load-balancers.$cluster.$namespace.$name.tsx",
    [
      index("routes/load-balancers.$cluster.$namespace.$name._index.tsx"),
      route("events", "routes/load-balancers.$cluster.$namespace.$name.events.tsx"),
      route("yaml", "routes/load-balancers.$cluster.$namespace.$name.yaml.tsx"),
    ],
  ),

  route("vpcs", "routes/vpcs._index.tsx"),
  route("vpcs/create", "routes/vpcs.create.tsx"),
  route(
    "vpcs/:cluster/:namespace/:name/edit",
    "routes/vpcs.$cluster.$namespace.$name.edit.tsx",
  ),
  detail("vpcs/:cluster/:namespace/:name", "routes/vpcs.$cluster.$namespace.$name.tsx", [
    index("routes/vpcs.$cluster.$namespace.$name._index.tsx"),
    route("addresses", "routes/vpcs.$cluster.$namespace.$name.addresses.tsx"),
    route("vms", "routes/vpcs.$cluster.$namespace.$name.vms.tsx"),
    route("events", "routes/vpcs.$cluster.$namespace.$name.events.tsx"),
    route("yaml", "routes/vpcs.$cluster.$namespace.$name.yaml.tsx"),
  ]),

  route("routers", "routes/routers._index.tsx"),
  route("routers/create", "routes/routers.create.tsx"),
  detail(
    "routers/:cluster/:namespace/:name",
    "routes/routers.$cluster.$namespace.$name.tsx",
    [
      index("routes/routers.$cluster.$namespace.$name._index.tsx"),
      route("appliance", "routes/routers.$cluster.$namespace.$name.appliance.tsx"),
      route("bgp", "routes/routers.$cluster.$namespace.$name.bgp.tsx"),
      route("tailscale", "routes/routers.$cluster.$namespace.$name.tailscale.tsx"),
      route("leases", "routes/routers.$cluster.$namespace.$name.leases.tsx"),
      route("events", "routes/routers.$cluster.$namespace.$name.events.tsx"),
      route("yaml", "routes/routers.$cluster.$namespace.$name.yaml.tsx"),
    ],
  ),

  route("transit-gateways", "routes/transit-gateways._index.tsx"),
  detail(
    "transit-gateways/:cluster/:name",
    "routes/transit-gateways.$cluster.$name.tsx",
    [
      index("routes/transit-gateways.$cluster.$name._index.tsx"),
      route("bgp", "routes/transit-gateways.$cluster.$name.bgp.tsx"),
      route("events", "routes/transit-gateways.$cluster.$name.events.tsx"),
      route("yaml", "routes/transit-gateways.$cluster.$name.yaml.tsx"),
    ],
  ),

  route("floating-ips", "routes/floating-ips._index.tsx"),
  route("floating-ips/create", "routes/floating-ips.create.tsx"),
  detail(
    "floating-ips/:cluster/:namespace/:name",
    "routes/floating-ips.$cluster.$namespace.$name.tsx",
    [
      index("routes/floating-ips.$cluster.$namespace.$name._index.tsx"),
      route("events", "routes/floating-ips.$cluster.$namespace.$name.events.tsx"),
      route("yaml", "routes/floating-ips.$cluster.$namespace.$name.yaml.tsx"),
    ],
  ),

  route("port-forwards", "routes/port-forwards._index.tsx"),
  route("port-forwards/create", "routes/port-forwards.create.tsx"),
  detail(
    "port-forwards/:cluster/:namespace/:name",
    "routes/port-forwards.$cluster.$namespace.$name.tsx",
    [
      index("routes/port-forwards.$cluster.$namespace.$name._index.tsx"),
      route("events", "routes/port-forwards.$cluster.$namespace.$name.events.tsx"),
      route("yaml", "routes/port-forwards.$cluster.$namespace.$name.yaml.tsx"),
    ],
  ),

  route("namespaces", "routes/namespaces._index.tsx"),
  route("namespaces/create", "routes/namespaces.create.tsx"),
  route("namespaces/:cluster/:name/edit", "routes/namespaces.$cluster.$name.edit.tsx"),
  detail("namespaces/:cluster/:name", "routes/namespaces.$cluster.$name.tsx", [
    index("routes/namespaces.$cluster.$name._index.tsx"),
    route("yaml", "routes/namespaces.$cluster.$name.yaml.tsx"),
  ]),

  route("topology", "routes/topology._index.tsx"),

  route("instancetypes", "routes/instancetypes._index.tsx"),
  route("instancetypes/create", "routes/instancetypes.create.tsx"),
  detail("instancetypes/:cluster/:name", "routes/instancetypes.$cluster.$name.tsx", [
    index("routes/instancetypes.$cluster.$name._index.tsx"),
    route("yaml", "routes/instancetypes.$cluster.$name.yaml.tsx"),
  ]),
  route(
    "instancetypes/:cluster/:name/edit",
    "routes/instancetypes.$cluster.$name.edit.tsx",
  ),
] satisfies RouteConfig;

export default [
  layout("routes/content.tsx", pages),
  route("auth/devbox-git", "routes/auth.devbox-git.ts"),
  route("auth/github", "routes/auth.github.ts"),
  route("auth/callback", "routes/auth.callback.ts"),
  route("auth/recovery", "routes/auth.recovery.ts"),
  route("auth/logout", "routes/auth.logout.ts"),
  route("dev-boxes/github", "routes/dev-boxes.github.ts"),
  route(
    "vms/:cluster/:namespace/:name/access",
    "routes/vms.$cluster.$namespace.$name.access.ts",
  ),
  route("api/search", "routes/api.search.ts"),
  route("api/ssh-keys/github", "routes/api.ssh-keys.github.ts"),
  route("api/fleet/:cluster", "routes/api.fleet.$cluster.ts"),
  route("api/network-map", "routes/api.network-map.ts"),
  route("api/catalog/:cluster", "routes/api.catalog.$cluster.ts"),
  route("api/networks/:cluster", "routes/api.networks.$cluster.ts"),
  route("api/datavolumes/:cluster", "routes/api.datavolumes.$cluster.ts"),
  route("api/router-attachable/:cluster", "routes/api.router-attachable.$cluster.ts"),
  route("api/vms/:cluster", "routes/api.vms.$cluster.ts"),
  route("api/gateways/:cluster", "routes/api.gateways.$cluster.ts"),
  route(
    "api/vms/:cluster/:namespace/:name/metrics",
    "routes/api.vms.$cluster.$namespace.$name.metrics.ts",
  ),
  route(
    "api/caches/:cluster/:namespace/:name/metrics",
    "routes/api.caches.$cluster.$namespace.$name.metrics.ts",
  ),
  route(
    "api/databases/:cluster/:namespace/:name/metrics",
    "routes/api.databases.$cluster.$namespace.$name.metrics.ts",
  ),
] satisfies RouteConfig;
