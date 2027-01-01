# kmc — multi-cluster KubeVirt private cloud

Polyglot monorepo:

| Component | Path | Role |
|-----------|------|------|
| **Console** | `console/` | Multi-cluster React Router UI (loaders/actions, consoles) |
| **Controller** | `cmd/`, `api/`, `internal/` | In-cluster Go reconcilers (`IPAddress`, `VPC`, pools, FIP/PF, …) |
| **Deploy** | `deploy/` | Cluster manifests (impersonator SA, controller) |

Networking control plane is the Go controller and CRDs under `kmc.ianunruh.com/v1alpha1`. The console is a multi-cluster client: it creates/patches/deletes `VPC`, `Router`, `RouterAttachment`, `FloatingIP`, `PortForward`, and `IPAddress` objects (and still builds guest VMs + cloud-init). Multus NADs (VPC), router policy ConfigMaps, appliances, VLAN assignment, and FIP/router IP claims are owned by the controller. Guest Multus free-address selection still runs in the console before VM create (create-with-address `IPAddress` lease); inventory is `IPAddress` CRs only.

## Stack

**Console**

- React Router 8 (framework mode, SSR)
- TypeScript + Vite
- Mantine (dark) with Geist Sans for the interface and Geist Mono for code and terminals
- `@kubernetes/client-node` (server-only)

**Controller**

- Go + controller-runtime
- CRDs under `kmc.ianunruh.com/v1alpha1`

## Layout

```
console/                 # web console (Node)
  app/                   # routes, domain modules, UI
  config/                # cluster and app catalog examples, local overrides ignored
  scripts/               # snapshot-run CronJob entrypoint
  Dockerfile             # image: ghcr.io/ianunruh/kmc
api/v1alpha1/            # CRD Go types (IPAddress, VPC, pools, FIP, PF, …)
cmd/kmc-controller/      # controller main
internal/
  controller/            # reconcilers
  ipam/                  # pure helpers
deploy/
  impersonator/          # platform SA + impersonate RBAC (console)
  controller/            # CRDs, RBAC, Deployment (kustomize)
Dockerfile.controller    # image: ghcr.io/ianunruh/kmc-controller
Makefile
```

## Prerequisites

- Node 22.22+ and pnpm 10 (the console image uses Node 24.24.0)
- Go 1.26.12+ (`GOTOOLCHAIN=auto` selects Go 1.27.5 or newer for the controller)
- Working `kubectl` against your clusters (OIDC/exec auth is fine for local console mode)

Default clusters: `prod-sjc1`, `homelab`.

## Setup — console (local / kubeconfig mode)

```bash
cd console
pnpm install
pnpm dev
# or from repo root: make console-dev
```

Open [http://localhost:5173](http://localhost:5173).

Default **auth mode is `kubeconfig`**: no login, API calls use your local kubeconfig contexts.

## Setup — controller

```bash
# Generate DeepCopy + CRD YAML (after editing api/)
make generate

# Unit tests + binary
make controller-test
make controller-build

# Run against kubeconfig without deploying the image
make controller-run   # --leader-elect=false
```

Deploy through `kcloud-ops/k8s/kmc-controller`. Keep its base CRDs and RBAC in
sync with the generated files in `deploy/controller`.

### Networking CRDs (`kmc.ianunruh.com/v1alpha1`)

| Kind | Scope | Short | Role |
|------|--------|-------|------|
| **VLANPool** | Cluster | `vlanpool` | Operator VLAN range for self-service VPCs (apply CRs; see examples) |
| **IPPool** | Cluster | `ippool` | Operator Multus IPv4 pool (apply CRs; see examples) |
| **VPC** | Namespaced | `vpc` | Self-service private network; controller assigns VLAN + owns Multus NAD |
| **IPAddress** | Namespaced | `ipaddr` | Single IPv4 claim (create = allocate race via name); status.gateway/dns filled from IPPool/VPC when present |
| **VMDNSBinding** | Cluster | `vmdns` | Reserves a full hostname for a VM and projects its selected IPv4 to ExternalDNS |
| **FloatingIP** | Namespaced | `fip` | Public float hold/associate; owns companion `IPAddress` claim; Router projects SNAT/DNAT |
| **PortForward** | Namespaced | `pf` | Port DNAT rule (Router projects into policy) |
| **Router** | Namespaced | `rtr` | Shared router: policy ConfigMap, agent RBAC, gateway claims, KubeVirt appliance; optional Tailscale subnet router; optional ToR/PE BGP (`spec.bgp`) |
| **RouterAttachment** | Namespaced | `rtratt` | Join a VPC to a Router (private NIC + DHCP/DNS); optional `spec.bgp` listen-range toward guests; lives in the VPC namespace |
| **TransitGateway** | Cluster | `tgw` | Shared VLAN + per-router IPs + propagated static routes (AWS TGW analogue); optional `spec.qos.paths` pairwise WAN delay via `tc netem`; optional `spec.bgp` eBGP for learned more-specifics |

**Router CR** (`routers.kmc.ianunruh.com`, shortName `rtr`) is implemented in the Go controller. It owns:

- Policy ConfigMap `kmc-router-<name>` (`policy.json` + embedded `agent.py`)
- Agent ServiceAccount / Role / RoleBinding
- Gateway (and optional public) `IPAddress` claims
- KubeVirt appliance VirtualMachine + cloud-init Secret
- VPC NAD annotation `kmc.ianunruh.com/router` (mirrored to `VPC.status.routerRef` when a RouterAttachment is programmed)

Policy projection:

| Source | Policy field |
|--------|----------------|
| `RouterAttachment` + gateway claims | `interfaces[]` (attachment lives in the VPC namespace; `spec.routerRef.namespace` for cross-ns) |
| `Router.spec.external` | `external` |
| `Router.spec.tailscale` | `tailscale` (hostname, Secret ref, advertised VPC CIDRs + extraRoutes; no auth key) |
| `Router.spec.bgp` + `RouterAttachment.spec.bgp` + `TransitGateway.spec.bgp` | `bgp` (local AS, router-id, listen-range and eBGP neighbors, import/export allow-list; no raw FRR, no secret values) |
| controller `--cluster-pod-cidrs` / `--cluster-service-cidrs` | `clusterRoutes` (agent installs via the masquerade NIC before the external default) |
| `TransitGateway` attachments | `transit[]` (NIC + static routes + optional pairwise `qos`; no DHCP) |
| `IPAddress` on attached VPC with `spec.interface.mac` | `leases[]` |
| `FloatingIP` for attached VPC | `floatingIPs[]` |
| `PortForward` for attached VPC | `portForwards[]` |

`FloatingIP` / `PortForward` set `status.programmed` when the Router has rendered policy, and Ready when the agent reports Ready.

**RouterAttachment CR** (`routerattachments.kmc.ianunruh.com`, shortName `rtratt`) is the join between a Router and a VPC. Create it in the VPC namespace. Cross-namespace (AZ VPC → region router): set `spec.routerRef.namespace`. A VPC may have at most one attachment.

**Console:** Creates Router + RouterAttachment CRs only (no ConfigMap/VM orchestration). Attach/detach is create/delete of `RouterAttachment`. List/detail pages read CR status (and project leases from `IPAddress` / FIP / PF lists).

Controller flags for appliance cloud-init (pod NIC routes):

```text
--cluster-pod-cidrs=10.19.0.0/16
--cluster-service-cidrs=10.20.0.0/16
--reserved-asns=64600,64700,65533,65534   # optional; local ASNs routers may not use
--apiserver-url=https://…   # optional; default in-cluster
```

**BGP** is compiled into `policy.json` the same way Tailscale is: CRs describe intent, the Router controller writes neighbors, the guest agent renders FRR (`zebra` + `bgpd`). There is no BGPPeer CR. Import prefixes are fail-closed (required; never accept the default route, cluster pod/service CIDRs, or attached VPC CIDRs). Static TGW aggregates stay on `ip route`; BGP carries more-specifics. FRR `multipath-relax` plus `maximum-paths 32` installs eBGP ECMP (same-region speakers with distinct ASNs, or equal-length TGW paths). Tailscale `extraRoutes` can pin a covering prefix for laptop ingress — KMC does not advertise learned /32s into the tailnet.

Examples:

```bash
kubectl apply -f deploy/controller/examples/vlanpool.yaml
kubectl apply -f deploy/controller/examples/ippool.yaml
kubectl apply -f deploy/controller/examples/vpc.yaml
kubectl apply -f deploy/controller/examples/ipaddress.yaml
kubectl apply -f deploy/controller/examples/floatingip.yaml
kubectl apply -f deploy/controller/examples/portforward.yaml
kubectl apply -f deploy/controller/examples/router.yaml
kubectl apply -f deploy/controller/examples/transitgateway.yaml

kubectl get vlanpool,ippool,tgw
kubectl get vpc,ipaddr,fip,pf,rtr,rtratt -A
```

`IPAddress` / `FloatingIP` recommended object name: IPv4 with dots → dashes (`10.40.1.20` → `10-40-1-20`) so concurrent creates collide with HTTP 409.

Tenant RBAC example: `deploy/controller/rbac/user-networking-example.yaml` (CRUD on namespaced CRs; get/list on cluster pools).

### Console IPAM via `IPAddress` CRs

Guest Multus IPs are claimed as namespaced `IPAddress` objects (create = lease; 409 → try next free). Object name is the address with dots → dashes. Claims carry `spec.interface.mac` + `claimRef` (VirtualMachine) so the Router controller can project DHCP leases.

- **Console create:**
  - **Router-backed VPC Multus:** stamps MAC + `dhcp4` netplan only (no pre-claim). Controller allocates the `IPAddress` after the VM exists; Router projects the DHCP lease from MAC.
  - **Static Multus (IPPool / VPC without router):** still pre-claims before create (static netplan needs the address in cloud-init) and stamps annotations.
- **Controller (`VirtualMachineIPAMReconciler`):** adopts existing claims (sets ownerRef for GC), backfills missing Multus claims (including router-backed DHCP NICs), keeps `spec.interface.mac` in sync with the live NIC (VM spec, else VMI status — CAPK templates omit `macAddress`, and KubeVirt issues a new MAC on VMI recreate), fills hostname once, and stamps `kmc.ianunruh.com/ipv4` when empty. Skips router appliances (`role=router`).

Requirements:

1. Controller CRDs and RBAC installed via `kcloud-ops`
2. Operator `VLANPool` / `IPPool` CRs (examples under `deploy/controller/examples/`)
3. Tenant create/list/delete on networking CRs (see `deploy/controller/rbac/user-networking-example.yaml`)

VM delete GC-releases ownerRef claims; console also deletes by address/`claimRef` as belt-and-suspenders. Create-VM failure rolls back claims best-effort.

### VM DNS names

In **VM → Networking → DNS names**, choose **Bind name**, enter an unused
hostname such as `web.kcloud.zone`, and select a KMC allocation or associated
floating IP. Repeat for aliases. **Change target** switches the address without
releasing the name. **Remove** releases just the name. The console uses the
cluster's configured zones and rejects zone apexes and wildcards.

**Overview → Connection Details** shows each hostname and its target. Copy
the hostname directly or use **Manage DNS** to edit it. When the status
changes from **Publishing** to **Configured**, you can also copy the SSH
command. DNS caches may still need time to update.

Connection Details shows the pod IPv4 address only when the VM has no
guest or allocated IPv4 address, Tailscale endpoint, or configured DNS name.
For a pod-only VM, use **Open SSH terminal** to connect through the console.
**Networking** lists the individual interfaces and their addresses.

Each binding reserves one hostname across the cluster. Its immutable VM
reference includes the namespace, name and UID. The target is an `IPAddress`
or `FloatingIP` object in that namespace. KMC checks ownership and allocation
status, including the private and public claims for a floating IP. A stopped
VM keeps its name. If the target becomes ineligible, KMC withdraws the A
record and keeps the binding pending until the target is valid again or you
change it. Deleting the VM releases its bindings, even if a replacement uses
the same VM name.

DNS does not open ports or configure routing. Publishing a private IP in a
public zone makes the address visible to anyone who looks up the name.
The router's private `vpc.local` records work independently.

**Rollout via kcloud-ops**

1. Promote `k8s/external-dns` first. The separate `external-dns-kmc` release
   installs the [DNSEndpoint CRD](https://kubernetes-sigs.github.io/external-dns/latest/docs/sources/crd/)
   and watches only `kmc.ianunruh.com/resource=vm-dns` in `kmc-system`.
   It uses the existing Route 53 credentials, a unique TXT owner per cluster
   and `sync` for cleanup. Keep those owner IDs stable. The primary release
   keeps its `upsert-only` policy.
2. Promote `k8s/kmc-controller` with the new controller image, CRD, RBAC and
   `kmc-system/kmc-vm-dns` ConfigMap. Its comma-separated `data.zones` must
   match the intended ExternalDNS domain filters. Removing a zone withdraws
   the matching endpoints. Allow cleanup before narrowing the ExternalDNS filters.
3. Promote `k8s/kmc` with the new console image. The console reads that same
   ConfigMap under the caller's identity. Only trusted DNS administrators
   should have cluster-wide `get/list/create/update/delete` on
   `vmdnsbindings.kmc.ianunruh.com`. The tenant networking role excludes it.

Check `kubectl get vmdns` and `kubectl -n kmc-system get dnsendpoints`.
`Submitted` means an endpoint exists. `Observed` means ExternalDNS has read it.
Verify the answer with `dig +short A web.kcloud.zone` after the next sync and
the 60-second TTL. A record owned by another DNS writer may prevent publication.

**Images**

| Image | Contents |
|-------|----------|
| `ghcr.io/ianunruh/kmc` | Console + snapshot job (`scripts/snapshot-run.ts`) |
| `ghcr.io/ianunruh/kmc-controller` | Go controller |
## Auth modes

| Mode                     | `KMC_AUTH_MODE`       | Behavior                                                                                                                                                                                                                        |
| ------------------------ | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **kubeconfig** (default) | `kubeconfig` or unset | Uses local kubeconfig. Optional GitHub login only for `/me` identity preview.                                                                                                                                                   |
| **impersonate**          | `impersonate`         | Requires a signed-in user. Calls each cluster with platform credentials and the user’s `Impersonate-User` and `Impersonate-Group` headers. |

### Edge SSO

Both deployed consoles use `impersonate` with `KMC_AUTH_PROVIDER=edge-oidc`.
Deploy exclusively through the [kcloud-ops runbook](https://github.com/ianunruh/kcloud-ops/blob/main/k8s/kmc/README.md).
The production server requires HTTPS, impersonation and a strong
`KMC_SESSION_SECRET`. Use `pnpm dev` for local kubeconfig access.

```dotenv
KMC_AUTH_MODE=impersonate
KMC_AUTH_PROVIDER=edge-oidc
KMC_PUBLIC_URL=https://console.kcloud.io
KMC_OIDC_ISSUER=https://auth.kcloud.io
KMC_OIDC_AUDIENCE=kmc
KMC_OIDC_ALLOWED_GROUPS=kcloud-ops:k8s-admins
```

Envoy handles the browser redirect and sends the ID token in
`Authorization: Bearer`. KMC verifies RS256 against the configured Dex
`/keys`, checks expiry, issuer, audience, authorized party and the
authorization-code ID token claims, then checks the session at
`/token/introspect`. Signing keys are cached for five minutes with a
five-second cooldown on unknown signing keys. Keep the issuer reachable from
the web pod. Invalid credentials or a failed session check return 401.
Use **Sign in again** to restart gateway sign-in and return to the current
page. If KMC couldn’t verify the session, **Try again** checks it without
clearing gateway cookies. Neither action resubmits a form.
If another tab is signing in, the console pauses automatic refresh. Tabs
showing a sign-in prompt reopen their own pages once sign-in succeeds.
Select **Sign in here instead** to take over an interrupted sign-in.

The deployed Dex sessions expire after one hour without Dex activity or
24 hours total. Using the console doesn’t reset the Dex idle timer, so the
session can end before the ID token expiry shown on `/me`.
Edge mode ignores login cookies and unsigned identity
headers and requires a registered platform account for every cluster.

The GitHub connector supplies the verified email, `preferred_username` and
a positive, safe numeric account ID in `federated_claims.user_id`. The opaque
Dex subject is only used to check the introspection response. KMC maps only
explicitly allowed teams. Check the account ID and effective principal on
`/me`. The SSH, serial and psql terminals enforce the configured browser
origin and recheck the original credential every minute. They close on
expiry, local sign-out, failed revalidation or after 30 minutes.
Kubernetes permissions and VM ownership are checked again on reconnect.

Sign out from the account menu to clear KMC and Envoy state, then confirm
Dex sign-out. The latter ends the shared Dex session. Clearing just the
gateway cookies can allow immediate SSO again. Use **Confirm with Dex** for
[VM recovery](docs/vm-recovery.md). The optional [GitHub App](docs/devbox-codex.md)
grants repository access separately. Only the exact machine
`POST /auth/devbox-git` uses a signed guest proof instead of SSO.
Kubernetes probes call `GET /healthz` directly on the pod for an empty 204.

### Identity mapping (impersonate)

Verified GitHub identity → Kubernetes principal (matches apiserver OIDC shape):

| Claim                                     | Header                                    |
| ----------------------------------------- | ----------------------------------------- |
| primary verified email                    | `Impersonate-User: oidc:<email>`          |
| teams admitted by the provider | `Impersonate-Group: oidc:<org>:<team>`    |
| always                                    | `Impersonate-Group: system:authenticated` |

Example: `oidc:me@ianunruh.com` + `oidc:kcloud-ops:k8s-admins`.

Auth is applied once in **root middleware** (`console/app/lib/auth/middleware.server.ts`). Loaders/actions stay flat — `getClusterClients()` reads the request-scoped actor from AsyncLocalStorage.

### Platform SA (already applied on prod-sjc1 / homelab)

Manifests live in `deploy/impersonator/rbac.yaml` (`kmc-system` namespace, SA `kmc`, ClusterRole `kmc-impersonator`). The SA only needs **impersonate** rights; effective power comes from the impersonated user/groups (e.g. existing `oidc-cluster-admin` binding).

Mint a token:

```bash
kubectl --context=homelab -n kmc-system create token kmc --duration=8760h \
  > console/config/secrets/homelab.token
```

### Cluster registry

Run these from `console/` (or pass absolute paths):

```bash
cd console
cp config/clusters.example.yaml config/clusters.yaml
# point tokenFile / tokenEnv at your SA tokens
```

Example entry:

```yaml
clusters:
  - id: homelab
    displayName: homelab
    apiServer: https://kubernetes.den1.kcloud.zone:6443
    caData: LS0t...
    tokenFile: config/secrets/homelab.token
    # Optional — enables VM, database and cache metrics (KubeVirt, CNPG, Valkey)
    # Prefer in-cluster URLs when kmc runs in the same cluster:
    #   http://kube-prometheus-stack-prometheus.monitoring.svc:9090
    # Cross-cluster: the edge-sso hostname works if kmc sends this cluster's
    # SA token as Bearer (allowlist kmc-system/kmc on the Prom/AM SecurityPolicy).
    prometheusUrl: https://prometheus.example.com
    # Optional — public S3 API for Object Storage (ObjectBucketClaim) UI
    # e.g. https://s3.kcloud.zone (homelab), https://s3.kcloud.io (prod)
    objectStorageEndpoint: https://s3.example.com
    # Optional — dual-home Multus guests (pod NIC routes to cluster)
    # network:
    #   podCIDR: 10.19.0.0/16
    #   serviceCIDR: 10.20.0.0/16
    #
    # Operator IPAM / VLAN pools are cluster-scoped CRs (not this YAML):
    #   kubectl apply -f deploy/controller/examples/ippool.yaml
    #   kubectl apply -f deploy/controller/examples/vlanpool.yaml
```

### IPAM (`IPAddress` claims)

When a Multus network on create matches an **IPPool** CR (or a self-service **VPC** with a private CIDR), the console:

1. Lists existing namespaced/cluster `IPAddress` claims for that pool (create = lease; no VM/VMI scan)
2. Picks the first free address in the pool window (excluding network, broadcast, gateway, and `exclude`)
3. Creates an `IPAddress` (object name = address with dots → dashes; 409 → try next free)
4. Annotates the VM (`kmc.ianunruh.com/ipv4`, `kmc.ianunruh.com/ipam-pool`) and injects cloud-init `networkData` (static netplan when no shared router; DHCP when a Router is attached)
5. Releases claims on VM delete (and rolls back on create failure)

**Multi-attach:** Launch VM can attach multiple Multus NADs (up to 8). Each attachment that has a pool gets its own claim; netplan matches NICs by MAC. Only one default route is installed (first Multus with a gateway, else the first pooled NIC). Empty network list keeps the historical **pod network only** behavior.

**Dual-home (default):** When any Multus network is selected, kmc also attaches the **pod network** (masquerade) as the **first** interface so KubeVirt port-forward / browser Terminal can reach guest `:22`. Multus remains L3 primary (default route). Both NICs get stamped MACs; cloud-init netplan matches them by MAC (no interface rename). Cluster routes (`network.podCIDR` / `serviceCIDR` from `clusters.yaml`) go via the masquerade gateway (`10.0.2.1`) so guest → pod/service traffic uses the pod NIC. Opt out on Launch VM → “Include pod network (management)” for Multus-only guests.

The lease source of truth is the `IPAddress` API (same as FloatingIP / Router claims). Concurrent creates race on object name (HTTP 409); a single-process lock serializes allocate within one console replica.

### GitHub OAuth App for local development (`KMC_AUTH_PROVIDER=github`)

1. Create a GitHub OAuth App:
   - Homepage: `http://localhost:5173`
   - Callback: `http://localhost:5173/auth/callback`
2. Request org access so `read:org` can list teams.
3. Configure env:

```bash
cd console
cp .env.example .env
# edit .env — set KMC_AUTH_MODE=impersonate, GitHub client id/secret
# KMC_SESSION_SECRET: openssl rand -hex 32
pnpm dev
```

`console/.env` is gitignored; `.env.example` is the template. Vite/React Router loads `.env` into `process.env` on `pnpm dev` (CWD = `console/`).

Visit `/me` after login to verify `Impersonate-User` / groups match `kubectl auth whoami`.

## Config

| Env                        | Default                 | Description                                                                   |
| -------------------------- | ----------------------- | ----------------------------------------------------------------------------- |
| `KMC_AUTH_MODE`            | `kubeconfig`            | `kubeconfig` \| `impersonate`                                                 |
| `KMC_AUTH_PROVIDER` | `github` | `github` or `edge-oidc` |
| `KMC_OIDC_ISSUER` | — | HTTPS external Dex origin for this environment |
| `KMC_OIDC_AUDIENCE` | — | Dedicated console client, with a separate `<audience>-recovery` PKCE client |
| `KMC_OIDC_ALLOWED_GROUPS` | — | Comma-separated exact `org:team` slugs for admission and Kubernetes projection |
| `KMC_CLUSTERS_CONFIG`      | `config/clusters.yaml`  | Cluster identity registry (relative to console CWD)                           |
| `KMC_APP_CATALOG_CONFIG`   | `config/app-catalog.yaml` | YAML file for `/apps`, relative to the console working directory |
| `KMC_SETTINGS_CLUSTER`     | first cluster in YAML   | Cluster for app-level prefs (SSH keys ConfigMaps in `kmc-system`)             |
| `KMC_CONTEXTS`             | `prod-sjc1,homelab`     | Fallback cluster list when YAML missing (kubeconfig mode)                     |
| `KMC_IMAGE_NAMESPACE`      | `vm-images`             | Namespace for golden images (list/import + Launch VM PVC scan)                |
| `KMC_SESSION_SECRET`       | —                       | ≥32 chars for Git handles, session-bound encryption and legacy cookies            |
| `KMC_GITHUB_CLIENT_ID`     | —                       | GitHub OAuth App client id                                                    |
| `KMC_GITHUB_CLIENT_SECRET` | —                       | GitHub OAuth App client secret                                                |
| `KMC_GITHUB_ORGS`          | —                       | GitHub provider only. Allowed orgs whose teams become Kubernetes groups |
| `KMC_PUBLIC_URL`           | `http://localhost:5173` | Public origin for OAuth, WebSockets and production action requests             |
| `KMC_USERNAME_PREFIX`      | `oidc:`                 | Match apiserver username prefix                                               |
| `KMC_GROUPS_PREFIX`        | `oidc:`                 | Match apiserver groups prefix                                                 |
| `KMC_CONSOLE_SSH_USER`     | `ubuntu`                | Guest username for browser SSH terminal                                       |
| `KMC_PSQL_TERMINAL_ENABLED` | `false`                 | Set to `true` to enable the browser psql terminal for all databases. |
| `KMC_DEVBOX_IMAGE`         | (prefers general-purpose Ubuntu) | Ubuntu cloud image for Dev Boxes (`name` or `namespace/name`) |
| `KMC_SNAPSHOT_JOB_IMAGE`   | `ghcr.io/ianunruh/kmc:latest` | Container image for per-VM snapshot CronJobs (`scripts/snapshot-run.ts`) |
| `KMC_RECOVERY_IMAGE`       | `ghcr.io/ianunruh/kmc-recovery:latest` | [Offline VM recovery](docs/vm-recovery.md) helper. Pin a trusted digest in production. |

When a gateway terminates TLS, set `KMC_PUBLIC_URL` to the HTTPS origin that users open in their browsers. React Router checks form submissions against this origin. The production server rejects a missing or insecure origin.

## Features (MVP)

See [Connect a Dev Box to Codex](docs/devbox-codex.md) for the web setup, GitHub App configuration and personal Tailscale access. The [agent workspace proposal](docs/agent-workspaces.md) builds on Dev Boxes to give coding agents isolated, time-limited environments.

- **Region and project** in the header select a Kubernetes cluster and namespace. Resource lists default to `prod-sjc1` when configured. Select **All regions** for a combined list (`?cluster=*`). In that view, choosing a project also selects its region. The project picker includes VM-enabled namespaces and additional namespaces visible in the current inventory. Region-wide pages carry the project forward without filtering shared resources. Links preserve scope in the URL, including when opening creation forms. Switching scope on a resource opens the corresponding list.
- **Search** with **⌘K** or **Ctrl+K** for services, creation actions, catalog apps and resources across regions. Try a name, IP address or hostname. Search uses the caller's Kubernetes permissions, favors matches in the current project, and flags incomplete inventories. Recent resources are kept in the current browser tab and checked against fresh results.
- **Pinned** in the navigation drawer holds starred services and App Catalog destinations. Star a card to pin that exact regional URL. Prod and Homelab can be pinned independently and open in new tabs. Unstar from the drawer or catalog. Pins and collapsed groups are saved per account in this browser.
- **Home** (`/`) links to Virtual Machines, Dev Boxes and the App Catalog. Select **Launch VM** or **Create Dev Box** to open the corresponding form. When the catalog defines `statusUrl`, **Status** opens the status page in a new tab. The [network map](docs/fleet.md#home-network-map) shows the latest Backbone or WAN latency.
- **Projects** (`/dashboard`) opens the selected project's overview or a searchable list when **All projects** is selected. Bookmark a view such as `/dashboard?region=homelab&project=sandbox`. Resource counts link to the corresponding inventory. Health shows workload issues and quota usage of 85% or more. Capacity shows Kubernetes ResourceQuota usage and limits, or container and volume requests when limits are unavailable. Recent events shows the ten latest Kubernetes events or warnings in the namespace. **Home** always returns to the shortcuts and network map while keeping the selected project and region.
- **App Catalog** (`/apps`) shows public production apps by default. Selecting **Homelab** switches to **All access** because every homelab app requires private network connectivity. To see both regions including VPN apps, use `/apps?region=all&access=all&group=region`. Search, grouping, network access and SSO filters are bookmarkable. **Public** apps can still require sign-in.
  - Edit `kcloud-ops/k8s/kmc/base/app-catalog.yaml` for both consoles. Kustomize generates the `kmc-app-catalog` ConfigMap. Kargo checks `main` every ten minutes and automatically promotes the selected manifest commit and console image through homelab and then production. Once Kubernetes updates the mounted file, reload `/apps` to see the change. Catalog edits require no image build or pod restart.
  - For local development, run `KMC_APP_CATALOG_CONFIG=../../kcloud-ops/k8s/kmc/base/app-catalog.yaml pnpm dev` from `console/` or copy [the example](console/config/app-catalog.example.yaml) to `console/config/app-catalog.yaml`. Missing or invalid YAML makes only `/apps` unavailable. Check the console logs for the failing field.
  - Each app needs a name, description, category and at least one regional destination with an HTTP or HTTPS URL and `public` or `vpn` access. Check network reachability and the active SecurityPolicy or app sign-in options before setting `access` and optional `sso` (`github` or `plex`). New categories appear in file order. Omit `icon` and `color` for the defaults or reuse an [existing icon](console/app/apps/shortcuts.ts) and a theme color.
- **Dev Boxes** (`/dev-boxes`) default to the **Codex** environment. Cloud-init installs the tools on an existing Ubuntu image. Finish setup in **Overview**. KCloud uses a private MetalLB address from `devbox.metallb.addressPool`. **My Tailscale** enrolls the guest through a browser approval and skips the LoadBalancer.
  - Select **Standard** for a Dev Box without Codex (`ubuntu`, `ubuntu-docker`, `ubuntu-docker-code`). The browser IDE template also creates an HTTPRoute and Envoy `SecurityPolicy`. Its per-box Dex `OAuth2Client` requires create/delete on `oauth2clients.dex.coreos.com` in the Dex namespace (see `deploy/controller/rbac/user-devbox-oidc-example.yaml`).
- **Virtual machines** (`/vms`) — list, create, detail, edit (labels always; size / preference / run strategy when stopped), stop/start/restart/pause/unpause/delete, **snapshots / in-place restore** (KubeVirt `VirtualMachineSnapshot` / `VirtualMachineRestore` on the VM detail page), **snapshot schedules** (per-VM CronJob + retention on the Storage tab), **serial console** (boot/debug) and **SSH terminal** (browser shell via platform key + port-forward). Console-created VMs stamp `kmc.ianunruh.com/owner` from the GitHub session (claimable later if missing).
  - Cluster prereqs: CSI external-snapshotter + VolumeSnapshotClass for the VM storage driver; KubeVirt feature gate `Snapshot` enabled; API `snapshot.kubevirt.io/v1beta1`
  - Snapshot schedules: CronJobs pull `ghcr.io/ianunruh/kmc:latest` by default (`KMC_SNAPSHOT_JOB_IMAGE`); kmc creates a ConfigMap + SA/Role + CronJob in the VM namespace that runs `scripts/snapshot-run.ts`
- **Extra disks + hotplug** — secondary blank or existing DataVolumes (scsi, up to 8) on Launch VM or VM **Storage** tab; attach/detach by updating the VirtualMachine spec (`hotpluggable: true` disks/volumes). Live attach needs KubeVirt **`DeclarativeHotplugVolumes`** (do not also enable deprecated `HotplugVolumes`). Detach can keep or delete the DataVolume. Guests see unformatted block devices — format/mount inside the guest.
- **IPAM** — `IPAddress` claims from `IPPool` / VPC CIDRs; netplan cloud-init on create; leases project into router policy
- **VPCs** — self-service private networks via `VPC` CR (controller allocates VLAN + Multus NAD from `VLANPool`)
- **Routers** — `Router` CR (controller owns appliance, policy ConfigMap, gateway claims); multi-VPC attach/detach; external SNAT + floating IPs + port forwards
- **SSH keys** — signed-in users save named public keys (ConfigMap on the settings cluster); select when creating a VM
- **Expose VMs** — two planes (see matrix below): VPC L3 (floating IPs / port forwards) and pod L4/L7 (HTTPRoute / LoadBalancer)
- **HTTP routes** — create/list/detail/edit/delete Gateway API HTTPRoutes (companion ClusterIP Service, or expose-existing backend)
- **Load balancers** — Service type LoadBalancer with membership (single VM / group / labels) and multi-port edit

### Cache

Open **Data → Cache** (`/caches`) to see Hyperspike `hyperspike.io/v1` Valkeys and standalone Valkey Helm Deployments. A service named `valkey` appears under its application namespace. Other names appear as `namespace / name`. GitOps instances show their managing application and are read-only. KMC only offers deletion and generated passwords for its own resources.

To enable creation, install the Valkey operator through kcloud-ops, include the namespace in its watch scope and RBAC, and label that namespace `kmc.ianunruh.com/cache-allowed=true`. The label controls placement. Kubernetes still authorizes each request as the current user. Inventory uses list/get on Valkeys and Deployments. Creation checks the namespace and existing Services, Secrets, ConfigMaps, PVCs, StatefulSets and Deployments before creating a Valkey. KMC deletes only the Valkey and lets its operator clean up.

New caches are standalone and password protected. The default ephemeral mode evicts least recently used keys and loses data on restart. Append-only mode uses the default storage class and rejects writes at capacity. Deleting a KMC cache also deletes its managed volume. Use the **Access** tab for the service address and Secret reference.

Configure `prometheusUrl` in the cluster registry for metrics. New caches enable an exporter and ServiceMonitor and allow scrapes from the `monitoring` namespace. The charts query `redis_*` series by namespace, metrics service and exporter endpoint. If the exporter reports `redis_up=0`, check its credentials and connectivity separately from the workload's readiness.

### Exposing a VM

| Mechanism | Plane | What it gives you | Needs |
| --------- | ----- | ----------------- | ----- |
| **Floating IP** | VPC / Multus | Full public address → private guest IP (any protocol) | VPC + router external gateway |
| **Port forward** | VPC / Multus | Public `IP:port` → private `IP:port` (no dedicated FIP) | Same as FIP |
| **HTTPRoute** | Pod / masquerade | HTTP(S) host/path via ClusterIP + HTTPRoute on a Gateway | Guest pod NIC; listen on target port; existing Gateway (Envoy Gateway) |
| **Load balancer** | Pod / masquerade | L4 VIP (TCP/UDP), `externalTrafficPolicy: Local` | Guest pod NIC; MetalLB (or cloud LB) |

- **Reserve** a floating IP to hold a public address without mapping; **associate** to bind private; **disassociate** keeps the public held; **release** returns it to the pool.
- HTTPRoute / LB select **virt-launcher pod IPs**, not Multus guest addresses. Dual-home Multus VMs (include pod network) for pod-plane exposure.
- From a VM: **Expose** menu on the detail header, or the **Networking** tab.

- **Data volumes** — list, create (blank / PVC clone / HTTP), detail, delete
- **Images** — golden disks in `vm-images` (`KMC_IMAGE_NAMESPACE`): list, HTTP import (CDI DataVolume), set `cluster-preference` label, delete, Launch VM deep-link. Local file path remains `virtctl image-upload` (see below)
- **Cluster instance types** — list, create, detail, edit, delete
- **Namespaces (projects)** — list, create, detail, delete; optional **ResourceQuota** (`kmc-quota`) for CPU / memory / storage / VM / PVC hard limits with used-vs-capacity visualization on the detail page
- **Events + YAML** on detail pages
- **URL-driven list filters** — resource lists default to `prod-sjc1` when configured. Select another cluster or **All clusters** (`?cluster=*`) to share a different view.
- Cross-links between resources
- **Auto-refresh** is on by default for resource lists and live detail tabs.
  They update every 10 seconds, or every 4–6 seconds during VM transitions,
  recovery and Dev Box startup. Fleet and Network Map update every 30 seconds.
  Hidden or offline tabs wait until they are visible and online. Pause or
  resume from the header across tabs, or use **Refresh now** in the footer
  for a single update.
- Multi-cluster via kubeconfig **or** platform SA + impersonation

### Exposing VMs (HTTPRoute)

For **pod-network** VMs, kmc can create a Gateway API `HTTPRoute` that routes to the virt-launcher pod through a ClusterIP Service (same CNI path as any backend pod — e.g. Calico). The route attaches to an existing Gateway (Envoy Gateway). No VM network template changes are required.

1. Open **HTTP Routes → Create HTTP Route**
2. Pick cluster, namespace, and target VM
3. Set host / path / ports and select a parent Gateway (optional listener)
4. kmc creates:
   - **Service** (same name as the HTTPRoute) with selector `kubevirt.io/vm=<vm-name>`
   - **HTTPRoute** with a `backendRef` pointing at that Service and a `parentRef` to the Gateway
5. Labels mark ownership: `app.kubernetes.io/managed-by=kmc`, `kmc.ianunruh.com/vm`, `kmc.ianunruh.com/target-kind=VirtualMachine`

**Requirements**

- Guest must listen on the target port (kmc does not configure guest apps)
- Cluster has Gateway API + Envoy Gateway, and at least one Gateway the route can attach to
- Caller needs RBAC to create/delete `services` and `httproutes` (`gateway.networking.k8s.io`) in the namespace
- Multus guest IPs are **not** used as backends (Service selects the pod); a soft warning is shown when the target VM is Multus-attached
- TLS terminates on the Gateway listener, not on the HTTPRoute

**Delete** removes both the HTTPRoute and the companion Service; the VM is left intact.

**Multi-member backends:** Create HTTP Route or **Load Balancer** can bind a single VM, a **VM group** (kmc stamps `kmc.ianunruh.com/backend-group` on member pod templates), or a **label selector** on virt-launcher pods. HTTP routes use ClusterIP + HTTPRoute; Load Balancers use Service `type: LoadBalancer` with `externalTrafficPolicy: Local` (MetalLB / cloud LB for the VIP — Local avoids broken return paths common with Cluster policy on BGP MetalLB). Guests must listen on the pod/masquerade NIC.

### VPCs (self-service Multus + VLAN)

When the cluster has a **VLANPool** CR (and hypervisors expose those VLANs on the configured bridge, e.g. `br0` with VLAN filtering), users can create **VPCs** from the console:

1. **Create VPC** — pick cluster, vm-allowed namespace, name; optionally enable private IPAM (CIDR + optional gateway/DNS). Console creates a `VPC` CR only.
2. **Controller** allocates the lowest free VLAN from the `VLANPool`, creates the Multus `NetworkAttachmentDefinition` (bridge CNI + `vlan`), and sets `status.vlan` / Ready
3. **Launch VM** — choose the new NAD (alone or with other Multus networks); if the VPC has a CIDR, guest Multus IPs are claimed as `IPAddress` objects (see IPAM above)
4. **Delete VPC** — blocked while any VM still attaches to the NAD; controller removes the NAD and frees the VLAN

**Requirements**

- TOR / underlay already carries the VLAN range; nodes have the bridge with VLAN filtering
- Controller installed with NAD RBAC via `kcloud-ops`
- Tenant RBAC on `vpcs` (and related networking CRs); tenants do **not** need Multus NAD create rights
- Pure L2 by default (VM-to-VM on the VLAN); gateway is only for guest default routes if you provide one

Static Multus networks and cluster-scoped **IPPool** CRs continue to work for public / shared bridges.

### Shared routers (DHCP + DNS)

OpenStack-style **shared routers** provide per-VPC gateway, DHCP, and DNS without changing the cluster CNI (Calico stays primary).

| Piece                                | Role                                                                   |
| ------------------------------------ | ---------------------------------------------------------------------- |
| Router VM                            | Multus leg(s) on attached VPC(s) + pod NIC for the agent               |
| Policy ConfigMap `kmc-router-<name>` | Interfaces, static DHCP leases, agent script (survives VM recreate)    |
| In-guest agent                       | Owns private Multus L3 (`ip addr` by MAC); dnsmasq + FORWARD/SNAT/FIPs/port forwards |

**Flow**

1. Create a VPC with private IPAM (CIDR).
2. **Routers → Create** (or VPC detail → Create router) — attach one or more free VPCs. The router claims each VPC’s gateway IP.
3. Launch workload VMs on a VPC: kmc registers a static lease and configures the guest private NIC with **DHCP** (MAC-matched).
4. Guests get address / default route / DNS from the router (`<vm>.<vpc>.vpc.local`).
5. **Attach more VPCs** later from router detail (Multus hotplug — no appliance recreate). **Detach** with lease/FIP safety rails (force optional).

**Cross-VPC DNS (multi-homed guests):** DHCP advertises both the VPC zone and the parent `vpc.local` as domain-search so systemd-resolved routes all `*.vpc.local` queries to the router (not only the local VPC name). That matters when the guest also has a pod/cluster NIC with CoreDNS as a default-route resolver — without the parent zone, `dig other.other-net.vpc.local` returns empty while `dig @<gateway> …` works.

**External gateway + floating IPs + port forwards**

- Optional **public Multus** on create, or **Enable external gateway** on the router detail page (recreates the appliance VM with a public NIC)
- SNAT (MASQUERADE) for guest egress; **floating IPs** and **port forwards** live on the router policy and are applied by the same agent
- **Floating IP** = full 1:1 DNAT/SNAT of a public address to one private VM
- **Port forward** = map `publicIP:port` → `privateIP:port` (TCP/UDP) without giving the VM an entire public IP — multiple guests can share the router external primary (or a held public address)
- Requires cluster `network.podCIDR` / `serviceCIDR` (and CA) so the agent can reach the apiserver over the pod NIC

**Tailscale subnet router**

Advertise attached VPC CIDRs to a tailnet so clients on KCloud Tailscale can reach guests at their private IPs (no floating IP / port forward). The appliance is the subnet router — same L3 path as DHCP/SNAT.

- Requires **external gateway** (the appliance deletes the pod-NIC default route; `tailscaled` needs internet for control plane / DERP)
- `spec.tailscale.authKeySecretRef` names a Secret in the router namespace (never copied into `policy.json`). Agent Role is `get` on that Secret only
- Controller projects attached VPC CIDRs (plus optional `extraRoutes`) into `policy.json`; the agent installs Tailscale if missing, `tailscale up` / `set --advertise-routes`, and FORWARD `tailscale0` ↔ VPC NICs
- `--accept-dns=false` so MagicDNS does not fight dnsmasq; `--snat-subnet-routes` stays Tailscale default (guests see the VPC gateway as source)
- Does **not** advertise cluster pod/service CIDRs, the public pool, or `0.0.0.0/0`. Router `Ready` does not wait on Tailscale (`TailscaleReady` is a separate condition)
- New prefixes need Tailscale ACL approval unless `autoApprovers` is set for a tagged auth key (`tag:kmc-router`). Appliance recreate mints a new node (disk is a fresh golden clone)

```yaml
spec:
  external:
    multusNetwork: bridge-external
  tailscale:
    authKeySecretRef:
      name: kmc-tailscale-auth
      key: TS_AUTHKEY
```

```bash
kubectl create secret generic kmc-tailscale-auth \
  --from-literal=TS_AUTHKEY=tskey-auth-... -n default
```

Enable from **Routers → detail → Tailscale** after the external gateway is up. Disable stops advertising and runs `tailscale down` (the node remains in the tailnet until removed in the admin console).

```yaml
network:
  podCIDR: 10.19.0.0/16
  serviceCIDR: 10.20.0.0/16
  # dnsIP: 10.20.0.10   # optional
```

On create (or when enabling external), the console creates a **Router** CR only.
The **controller** provisions:

- ConfigMap `kmc-router-<name>` with `policy.json` + `agent.py` (self-update target)
- ServiceAccount + Role/RoleBinding (get/list/watch/patch that ConfigMap; `get` the Tailscale auth Secret when `spec.tailscale` is set)
- Gateway (and optional public) `IPAddress` claims
- KubeVirt appliance VirtualMachine + cloud-init Secret (agent token on the pod NIC)

The policy ConfigMap is owned by the Router control plane, not the appliance VM:
floating IP associations and DHCP leases survive deleting and recreating the
appliance. Public addresses are reserved via companion `IPAddress` claims
(FloatingIP / Router). The control plane is removed when the Router CR is deleted.

If the appliance **VirtualMachine** is deleted out-of-band (e.g. from the VMs
list), open **Routers → detail → Appliance** — the page shows **VM missing** and a
**Recreate appliance VM** form (image, size, SSH key). That updates
`spec.appliance` and sets annotation `kmc.ianunruh.com/recreate-appliance` to a
new nonce; the controller deletes the VM + cloud-init Secret (reminting the
agent token) and rebuilds. Do not use **Routers → Create** with the same name
while the Router CR still exists.

**Disassociate vs release:** Disassociating a floating IP unmaps it from the
private target but **keeps** the public address held (secondary IP stays on the
router; the companion `IPAddress` claim remains). **Release** deletes the
FloatingIP (and claim) so the address returns to the public pool. Held addresses
can be re-associated later without re-allocating. Deleting a guest VM also
disassociates its floating IPs into the held state (leases are removed; public
addresses are not released).

**In-guest agent** (`internal/router/agent/kmc-router-agent.py`, Python 3 stdlib only):

- Bootstrap copy is written by cloud-init; runtime source of truth is ConfigMap `agent.py`
- **Owns Multus L3** (not cloud-init netplan):
  - Private VPC ifaces: wait for MAC, `ip link set up`, `ip addr replace gateway/prefix`
  - Cluster CIDRs (`clusterRoutes`): via the KubeVirt masquerade NIC (`10.0.2.0/24`) **before** the external default, so `https://<ClusterIP>:443` does not blackhole out SNAT
  - External primary: wait for MAC, `ip addr replace primaryCidr`, default route via pool gateway, GARP
  - Secondary floating IPs / port-forward host addresses: `/32` on the public NIC
  - BGP/FRR before Tailscale; `tailscale up --auth-key=…` so a NeedsLogin cannot stall FRR
- Reports **Pending** while Multus NICs (private or external) are missing; **Ready** when L3 + dnsmasq are applied
- Watches the policy ConfigMap and applies DHCP/DNS, SNAT, 1:1 DNAT/SNAT floating IPs, port-level DNAT, and optional Tailscale subnet routing
- On each apply: rewrites static `dhcp-host` entries, **stops** dnsmasq, prunes the lease DB to MAC+IP pairs still in policy, then starts dnsmasq — so deleting a VM and recreating it can reuse the IPAM address with a new MAC (without this, dnsmasq keeps the old lease and logs `not using configured address … because it is leased to <old-mac>`)
- Heartbeats via `kmc.ianunruh.com/agent-heartbeat-at` (~30s); kmc marks the agent **Stale** if the heartbeat is older than 90s
- When kmc updates `agent.py`, the agent rewrites itself and re-execs

Cloud-init on the controller-owned appliance only bootstraps the **pod** NIC (cluster routes to the apiserver) plus the agent binary/token. Multus addresses (private gateways and the external primary) are never written by netplan on that path.

**Multi-VPC attach / detach (day-2)**

- Attach: mutate policy → patch router VM Multus NIC (hotplug) → stamp VPC `kmc.ianunruh.com/router` annotation. No SSH key / no recreate.
- Detach: refuse last interface; refuse workload leases / active FIPs unless force; mutate policy → hot-unplug (`state: absent`) → clear annotation.
- **Cluster prereq:** KubeVirt NIC hotplug (Multus thick + multus-dynamic-networks-controller, or migration-based LiveUpdate). Without it, attach leaves agent Pending/Error until the NIC appears.

**UI**

- **Routers** — create (multi-VPC select) / detail (attach/detach VPC); enable external gateway; Tailscale tab (subnet router); leases, floating IPs, and port forwards
- **Floating IPs** nav — list/filter all associations; disassociate / release
- **Associate floating IP** (`/floating-ips/create`) — pick VPC (must have router + external) + target VM (or private IP)
- **Port Forwards** nav — list/filter port maps; create / delete
- **Create port forward** (`/port-forwards/create`) — protocol + public/private ports + target VM; public defaults to router external primary
- **VPC detail** — router pointer, floating IP table, associate / disassociate
- **VM detail (Networking)** — DNS names, floating IPs and port forwards targeting this guest

**Limits**

- Multus budget: up to 8 Multus NICs (VPCs + optional external)
- A VPC can attach to only one router (gateway IP ownership)
- Cannot detach the last VPC (delete the router instead)
- Setting external later requires an SSH key (new cloud-init) and **recreates** the appliance (brief downtime)
- A public address cannot be both a full 1:1 floating IP and a port-forward host; delete port forwards (or disassociate the FIP) first
- Releasing a held FIP is blocked while port forwards still use that public address

**Policy sketch** (`policy.json` in the ConfigMap): `interfaces[]` (vpc, cidr, gateway, mac, domain, dhcp), `leases[]`, `external` (multusNetwork, primaryCidr, gateway, mac, snat), `tailscale` (hostname, authKeySecretName/Key, advertiseRoutes), `floatingIPs[]`, `portForwards[]` (id, public, publicPort, private, privatePort, protocol, targetVm, vpc).

### Golden images

Launch VM and routers clone from Bound PVCs in `vm-images` (or `KMC_IMAGE_NAMESPACE`). The **Images** nav lists those DataVolumes/PVCs, supports **HTTP import** via CDI, and edits the `kmc.ianunruh.com/cluster-preference` label (applied automatically at VM create).

**Install QEMU guest agent** is on by default in Launch VM. On first boot, cloud-init installs `qemu-guest-agent` and `traceroute` using APT, DNF, YUM or Zypper. If installation fails, it retries after 5, 15, 30, 60 and 120 seconds. APT refreshes its package lists on each attempt and uses IPv4 only on attempts 2, 4 and 6. These options apply only to the install commands. If all attempts fail, check `/var/log/cloud-init-output.log` in the guest.

**Import from URL (console)**

1. **Images → Import Image**
2. Cluster, name, HTTP(S) URL the **cluster** can reach, size (≥ image virtual size), storage class, volume mode (default Block), optional preference
3. kmc creates a DataVolume with `source.http`; watch phase/progress on the detail page

**Import from local file (virtctl)** — e.g. after curling an Ubuntu cloudimg:

```bash
virtctl --context=homelab image-upload dv ubuntu-server-resolute-amd64-20260722 \
  --namespace vm-images \
  --size=10Gi \
  --image-path=./resolute-server-cloudimg-amd64.img \
  --storage-class=ceph-block-ssd \
  --volume-mode=block \
  --access-mode=ReadWriteOnce \
  --uploadproxy-url=https://… \
  --insecure \
  --wait-secs=600
```

Then label preference (console detail page, or):

```bash
kubectl --context=homelab -n vm-images label pvc ubuntu-server-resolute-amd64-20260722 \
  kmc.ianunruh.com/cluster-preference=ubuntu --overwrite
```

### User SSH keys

Both **Create Dev Box** and **Launch VM** show your selections in a live summary. Choose the cluster and namespace under **Basics**, then set the instance type, disk size, and storage class under **Resources**. Open **Customize** to choose a Dev Box template and public Git repository, or to configure VM count, additional disks, networking, and startup options.

Under **SSH access**, choose a saved key, upload or paste a public key, or select a fingerprint from your signed-in GitHub account. Codex boxes also allow pairing later through **Overview**.

The GitHub option reads [public SSH keys](https://docs.github.com/en/rest/users/keys#list-public-keys-for-a-user) and checks your account ID and selection again at launch. It needs no repository permissions or GitHub App configuration. It copies one public key to cloud-init. Removing a key from GitHub later does not remove it from existing machines.

Saved SSH **public** keys are stored as ConfigMaps in `kmc-system` on a single **settings cluster** (`settingsCluster` in `clusters.yaml`, or `KMC_SETTINGS_CLUSTER`, else the first registered cluster). In impersonate mode the platform SA writes these without user impersonation; kmc enforces ownership from the GitHub session.

Apply the updated `deploy/impersonator/rbac.yaml` so SA `kmc` can manage ConfigMaps in `kmc-system` (Role `kmc-settings`). Manage keys at `/ssh-keys`; create VM can select a saved key or still accept a one-off paste.

## Safety

- **kubeconfig mode:** binds as a local console with no login. Do not expose beyond localhost.
- **impersonate mode** uses verified Dex identity in both deployments. Keep the HTTPS gateway and ingress restrictions in place. Prefer smoke-test VMs when exercising delete/stop.
- Platform SA tokens and `console/config/clusters.yaml` are gitignored under `console/config/secrets/` / local overrides.

## Scripts

From **repo root** (Makefile):

```bash
make console-dev          # cd console && pnpm dev
make console-check        # typecheck + lint + format check
make controller-build     # bin/kmc-controller
make controller-test      # go test ./...
make generate             # DeepCopy + CRD + RBAC from markers
```

From **`console/`**:

```bash
pnpm dev           # Vite dev server (HMR + serial console WS proxy)
pnpm build         # production build
pnpm start         # custom Node server (SSR + serial console WS)
pnpm typecheck     # typegen + tsc
pnpm lint          # typegen + type-aware Oxlint, including React hooks
pnpm lint:fix      # apply safe Oxlint fixes
pnpm format        # format with Oxfmt
pnpm format:check  # check formatting without writing
pnpm check         # typecheck + lint + format:check
pnpm test          # run console tests
```

Create new modules before importing them or registering routes in `app/routes.ts`. If a request hits that gap and Vite caches the failed import, the dev server restarts when the missing route, `~/` import or relative import appears. Ordinary edits still use hot reload.

### Offline VM recovery

Use **VM → Recovery** to add an SSH public key to the guest login or generate a temporary root password for the serial console. Recovery works with broken guest networking and requires downtime. See [supported Ubuntu disks, permissions and failure handling](docs/vm-recovery.md).

### Serial console

- UI: `/vms/:cluster/:namespace/:name/console` (xterm.js)
- Proxy: browser WebSocket → `ws(s)://…/api/vms/…/serial` → KubeVirt
  `…/virtualmachineinstances/{name}/console` (`plain.kubevirt.io`)
- Dev: Vite plugin attaches the upgrade handler on the same port as HMR
- Prod: `console/server.ts` (replaces `react-router-serve`)- Requires a live VMI and `get` on the console subresource
- Passwordless images: useful mainly for cloud-init / boot logs (no login)

### SSH terminal (browser shell)

Interactive shell without guest passwords or pasting private keys into the browser:

Codex Dev Boxes use a dedicated management key for each VM UID and pin the first host key seen through KubeVirt. The shared key below applies to other VMs.

1. On first use, kmc creates Secret `kmc-system/kmc-console-ssh` on the **settings cluster** (Ed25519 keypair)
2. VM / router create injects the **public** half into cloud-init `ssh_authorized_keys` next to the user’s key
3. UI **Terminal** opens `/vms/…/terminal` → WS `/api/vms/…/ssh` → KubeVirt `portforward/22` → server-side SSH with the platform private key as `ubuntu` (override with `KMC_CONSOLE_SSH_USER`)

**Requirements**

- Live VMI with OpenSSH listening
- Guest authorized_keys includes the platform key (VMs created through kmc after this feature)
- Caller needs `update` on `virtualmachineinstances/portforward` (included in `kubevirt.io:edit`)
- Platform SA needs Secrets in `kmc-system` (see `deploy/impersonator/rbac.yaml`)
- Multus guests need a **pod/masquerade** NIC (dual-home default on Launch VM) so port-forward dials a cluster-routable address; Multus-only guests often fail Terminal (use Serial, or recreate with dual-home)

**Not for older VMs** until recreated or the platform public key is added manually to the guest.
