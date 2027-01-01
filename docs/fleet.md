# Fleet dashboard

Open **Fleet** in the KMC sidebar or visit `/fleet`. The VM list is at `/vms`.
The dashboard reads the host clusters in KMC's existing registry. Cluster API
guests appear in inventory and contribute no extra host capacity.

Use the region selector in the header to narrow all views. Select a resource card to
change the chart. Hover over a graph or focus it and use the arrow keys to
see each series value and the sample time in your selected time zone. The
6-hour, 24-hour and 7-day windows use 5-minute, 15-minute and hourly samples,
respectively. The window sets the chart range and the
period for WAN and Backbone error totals.
Inventory and Health show the latest observation. Use the console refresh
control to update both.

On WAN and Backbone, maps show the latest RTTs by default. Inspect a latency
chart to see average RTTs for that interval or an error chart to see failure
percentages. Move off the graph, press Escape or leave the control to return
to the latest RTTs. The summary tables stay unchanged.

Fleet shows available node and capacity data first. The Fleet loader waits
up to 350 ms for the initial snapshot. Each unfinished cluster then updates
independently as inventory and metrics arrive. **Updating** identifies these
clusters. The chart window and selected tab determine which Prometheus
queries run. Blackbox Exporter probes load on WAN and Backbone, namespace usage loads
on Ownership and the fullest claim's history loads on Storage.

## Home network map

On **Home**, the network map opens on **Backbone**. Select **WAN** to see
round-trip times in both directions between Fremont and Aurora. **View in
Fleet** opens the selected view with historical charts.

The map loads separately from the shortcuts. It queries only the latest ICMP
success and round-trip time for the selected paths and skips inventory and
history. The server checks Fleet permissions on each request and caches
readings per user and source cluster for 30 seconds. **Failed** means the
probe failed. **No data** means the reading is missing or inaccessible.

## Reading the numbers

- **Compute** compares worker container CPU and memory working set against
  allocatable worker resources. Control planes count toward node readiness.
  Placement subtracts active container requests on each Ready, uncordoned
  worker, then counts whole shapes that fit both CPU and memory. This is an
  upper bound. Check init containers, VM overhead, taints, affinity, device
  availability, quota and storage topology before placement.
- **Storage** separates raw Ceph space, logical PVC requests and mounted
  filesystem use. The PVC chart follows the fullest currently measured claim
  per cluster for the entire window. Raw growth is relative to the first
  available sample in each series.
- **Network** shows five-minute receive and transmit rates in Mb/s. For each
  worker, Fleet uses the node-exporter counters for `bond0` when available
  and falls back to `ens18` on VM workers. Other interfaces, including bond
  members, bridges, VLANs and pod interfaces, are excluded. Workers without
  either uplink show missing coverage. Internal traffic such as Ceph can
  appear as transmit on one worker and receive on another.
- **WAN** (`/fleet?view=wan`) shows ICMP from each selected source cluster to
  Cloudflare (`1.1.1.1`) and to each remote site's Kubernetes API address.
  The cluster filter selects the origin, so both directions appear under
  **All clusters**. The table shows the latest probe result and round-trip
  time (RTT) in milliseconds, plus failures and error rate over the window.
  Each chart interval averages successful RTTs or shows the percentage of
  recorded probes that failed. Missing scrapes contribute to neither count.
  Inspecting any chart moves all four cursors together. The map shows
  site-to-site readings for that interval, including when you inspect Cloudflare.
- **Backbone** (`/fleet?view=backbone`) shows ICMP from `prod-sjc1` to
  Hurricane Electric in San Jose (SJC2), Denver (DEN1) and Kansas City (MCI3).
  The Xfinity handoffs at SJC2 and DEN1 and the IdeaTek handoff at MCI3 share their
  city's map pin with HE. Each interface has its own table row and latency
  and error-rate series. Select **All clusters** or **prod-sjc1** to see
  these probes. The map's arcs connect probe endpoints
  and don't trace the physical route. A router can rate-limit ICMP replies
  even when it forwards traffic normally.
- **Ownership** keeps namespaces distinct by cluster and reads
  `kmc.ianunruh.com/owner` from namespaces and VMs. Controller references
  group pod symptoms under workloads. They do not identify a person.
- **Health** groups findings by cluster, symptom and severity. Expand a group
  for evidence and suggested checks. CPU requests and measured PVC usage
  trigger a review at 90%. These are point-in-time checks, so a rollout can
  temporarily produce findings.

## Access and missing data

The loader uses the console's Kubernetes client for the effective user.
It requires permission to list nodes in each selected cluster. Other
inventory sources require their own cluster-wide list permissions. A failed
page invalidates that entire list. Expand **Data sources** or **Partial data**
to inspect individual source status and inventory time. Expand a cluster's
inventory line for request counts, transferred body sizes, cache use and
source timings. Timings overlap and include the original work on cache hits.

- A missing optional API, such as Cluster API on a host without guest
  clusters, appears as **Unsupported** in the details.
- Fleet looks up individual ReplicaSets only for pods with findings.
  Grouping under Deployments needs `get` on the affected ReplicaSets.
  The console tries at most 12 distinct owners per cluster, two at a time,
  for up to 1.2 seconds. Remaining findings keep their ReplicaSet names.
- **Partial data** indicates an unavailable cluster or a failed data source
  that affects the dashboard. A failed pod list also prevents monitoring.

Prometheus uses the existing per-cluster `prometheusUrl` and server-side
credentials. Before querying it, Fleet requires successful cluster-wide
node and pod lists and an affirmative Kubernetes `SelfSubjectAccessReview`
for `get` on `services/proxy` in the `monitoring` namespace. A missing
endpoint or denied review leaves inventory available. Review existing access
before enabling the dashboard for an operator. The dashboard grants no RBAC.

Overview cards identify partial coverage and use matching clusters for
usage and capacity. If usage is unavailable everywhere, CPU and memory cards
show labeled Kubernetes requests when available. A dash indicates missing
data. Gaps in a chart represent missing samples. Only reporting workers
contribute to traffic.

The server shares in-flight reads and cached results by auth mode, user,
groups and cluster. Inventory snapshots and completed views are cached for
20 seconds. Slower-changing lists such as namespaces and network resources
can be reused for 60 seconds, and missing optional APIs for 10 minutes.
Instant and range query results are cached for up to 30 seconds and two
minutes respectively, with a distinct key for each evaluation minute and
query. A denied monitoring review invalidates cached monitoring data for
that identity and cluster.

During a refresh of the same view, **Showing previous readings** indicates
that the browser kept a snapshot at most 30 seconds old for up to 10 more
seconds. A new result, including an access denial, replaces those readings.
Only summaries and the rows needed for the view reach the browser.

See [inventory sources](../console/app/fleet/inventory.server.ts),
[PromQL templates](../console/app/fleet/metrics.server.ts) and
[ICMP queries](../console/app/fleet/icmp.server.ts) for the exact API paths,
recording rules and matching labels.

The prod Blackbox Exporter overlay in `kcloud-ops` sets `path="backbone"`,
`instance` (IP), `pop` and `provider` on each backbone probe. Use a distinct
provider and PoP pair for each chart line. Add new PoP coordinates to the
[map sites](../console/app/fleet/map-sites.ts). Unmapped destinations
still appear in the table and charts.
