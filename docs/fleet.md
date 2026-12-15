# Fleet dashboard

Open **Fleet** in the KMC sidebar or visit `/fleet`. The VM list remains at `/`.
The dashboard reads the host clusters in KMC's existing registry. Cluster API
guests appear in inventory and contribute no extra host capacity.

Use the cluster selector to narrow all six views. Select a resource card to
change the chart and use the arrow keys or a pointer to inspect samples. The
6-hour, 24-hour and 7-day windows use 5-minute, 15-minute and hourly samples,
respectively. Timestamps are UTC. The window changes the charts only.
Inventory and Health show the latest observation. Use the console refresh
control to update both.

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
- **Network** sums worker physical receive and transmit rates separately.
  Check worker coverage before comparing clusters. Internal traffic can
  appear at both ends of a connection.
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
to inspect individual source status and inventory time.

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

The server shares inventory and metric projections for up to 20 seconds by
auth mode, user, groups and cluster. Metrics additionally vary by window and
evaluation minute. The browser receives summaries, never registry tokens
or full Kubernetes objects.

See [inventory sources](../console/app/fleet/inventory.server.ts) and
[PromQL templates](../console/app/fleet/metrics.server.ts) for the exact
API paths, recording rules and matching labels.
