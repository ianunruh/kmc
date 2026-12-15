# Network map exploration

Design proposal against `3482970`. The examples use synthetic IPv4 data. No cluster was queried.

**Start with “Why would this connection go there?”** Keep the current attachment map for discovery. Select a VM interface or an exposure to explain one flow, then pin the first place where intent, policy and runtime disagree. A useful answer can stop at a router and name the missing observation.

![Proposed map with web-01 selected and actions to explain a forward or trace to a VIP or database](network-map/overview.png)

The mockups use four preset investigations. **Add telemetry** switches between what a new console view could assemble from existing sources and what additional instrumentation could reveal. Both modes use sample data. In the product, the sources available to the viewer would determine which evidence appears.

## A first case worth shipping

An operator sees a Ready port forward for `203.0.113.7:443/TCP → web-01:8443`. A full floating IP on the same address points at `legacy-01`. Both links can appear on the map.

1. Select the port forward. Sketch both destinations and focus the router that owns the public IP.
2. Compare both resource specs with that router's rendered policy. [The renderer](../internal/controller/router_policy_render.go) removes the conflicting forward when the floating IP has a private address. A held address without an association can still host forwards. The console's [creation options](../console/app/vpcs/vpcs.server.ts) filter associated addresses, but objects can change independently.
3. Explain why the badge can disagree. [PortForward reconciliation](../internal/controller/portforward_controller.go) uses [router-level readiness](../internal/controller/router_lookup.go). It does not look for this rule in the document or in the appliance. Looking only at the agent's rule order would give the wrong answer here.
4. Show **“Forward omitted from policy. The floating IP maps TCP 443 to legacy-01:443.”** Link both objects and the relevant policy rows. If access to policy is denied, show **“Possible conflict. Rendered policy unavailable.”** No guess about packets.
5. With future telemetry, inspect the installed rule, then the mapping for the exact connection, then any observed reply. Distinguish new connections from existing state. An established mapping can outlive a rule change.

**Verified locally.** A temporary Go test called `buildPolicyDoc` and `PortForwardReconciler.Reconcile` against the same fake Kubernetes client. It held the router at Ready with policy generation 84 and varied only the floating IP's private address. In both cases the forward reported `Ready` and `programmed=true`. The rendered document included one forward for the held IP and zero for the associated IP. This verifies the control-plane discrepancy. It makes no claim about a running appliance.

![The requested TCP 8443 target is absent from the router policy even though the forward reports Ready](network-map/port-forward.png)

Ship this comparison first. It works with existing resources where the caller can read the relevant policy, and it exercises the same permissions and evidence handling that more complex traces will need.

## What exists

| Surface | Reuse | Boundary |
| --- | --- | --- |
| [Map route](../console/app/routes/topology._index.tsx), [graph](../console/app/topology/network-graph.tsx) and [types](../console/app/lib/types.ts) | Cluster and namespace scope, SVG layout, hover neighbors, keyboard resource links, missing NADs and unreachable clusters | The three columns encode attachment and exposure. Router appliances appear as VMs. A shared pod node, a TGW hub or two NICs on a VM cannot establish forwarding. Namespace filtering can hide a shared router. |
| [Topology loader](../console/app/topology/topology.server.ts) | VM template networks, NetworkAttachmentDefinitions (NADs), collapsed transit clones, associated floats, forwards and inferred Service membership | Private-IP fallback uses a namespace/address annotation index. Public pool matching takes the first covering pool. Some optional reads become empty sets. HTTPRoute resolution looks at the first rule and first backend reference. Preserve ambiguity, read errors and unresolved targets. |
| [VM details](../console/app/vms/vms.server.ts), [VM IPAM](../internal/controller/virtualmachine_ipam.go) and [router details](../console/app/vpcs/routers.server.ts) | VMI interface name, MAC, IP and link state, claim identity, attachments, agent status, transit probes, leases and mappings | VM details can fall back to spec MAC. Preserve both sources. Router detail reconstructs reservations and translations from CRs in the router namespace. The controller projects across attached VPC namespaces. Neither a claim nor a reservation proves a DHCP ACK. |
| [TGW controller](../internal/controller/transitgateway_controller.go), [transit routes](../internal/controller/router_transit.go) and [BGP compiler](../internal/controller/router_bgp.go) | Ready peer VPC CIDRs and extra prefixes become static routes. Guest listen ranges import allowed routes. BGP-enabled transit peers can re-export learned prefixes. | Model the TGW as a shared fabric between router NICs. The static aggregate and a learned more-specific can coexist. Peer ICMP RTT and loss are directional checks between appliances only. |
| [Router BGP](../console/app/vpcs/bgp-graph.tsx), [TGW mesh](../console/app/transitgateways/bgp-graph.tsx) and [speaker loader](../console/app/transitgateways/transitgateways.server.ts) | Peer sessions, counts, advertised lists, local BGP prefixes, next hops and AS path | The [agent](../internal/router/agent/kmc-router-agent.py) derives neighbor `received` by matching local next hops, caps per-neighbor lists at 128 and flattens paths. An absent prefix cannot prove rejection. One-sided session reports need explicit labeling. |
| [Policy document](../internal/router/policy.go), [control plane](../internal/controller/router_controlplane.go), [Router status](../api/v1alpha1/router_types.go) and [agent](../internal/router/agent/kmc-router-agent.py) | `kmc-router-<name>` contains `policy.json`. Agent annotations feed Router status, including errors, heartbeat, apply time and BGP summaries. | Interface and transit status include controller projections. The agent's applied fingerprint stays local. BGP can report a separate error while the agent is Ready. No general kernel route, lease-event or translation readback reaches the map. |

## Interaction

**Enter from the map.** Retain hover and direct links. Add a keyboard-accessible **Trace from** action per NIC, **Trace to** on a destination, and **Explain** on public mappings. Also allow a typed IP. Resolve relative to cluster, namespace and network. Ask for a NIC or routing domain when ambiguous. Carry protocol and both ports so equal-cost paths and NAT are meaningful. Offer a prefix and a MAC as alternate entry points from BGP and leases.

**Keep the question fixed.** Pin the tuple, direction, snapshot time and incomplete sources. Collapse unrelated nodes. Reveal authorized shared routers outside the namespace with their namespace shown. Retain a boundary for unavailable evidence. Keep a back link to the original scope and scroll position. Resource links open the existing VM networking, Router BGP, TGW BGP, leases, events or YAML views. A share link re-evaluates the query under the viewer's permissions and labels the new time.

**Inspect one decision.** Select any hop to see ingress, tuple before and after, rule or route candidates, winning reason, egress, evidence time and next check. Pair line styles with text. Use “expected” for a prediction, “reported” for component status, “installed” for readback and “observed” for a matching event. Label stale, truncated, denied and unsupported sources separately. Keep a text equivalent of the path. Returning from a detail preserves the query.

**Trace the reply independently.** Carry the original and translated tuples. Start from the expected responder or actual reply source, reverse any stateful mapping in the appropriate place, and perform independent lookups. Call out asymmetry, alternate next hops and an unknown return path. Never infer a successful connection from a forward route.

### Four mock investigations

| Question | With existing sources | With additional telemetry |
| --- | --- | --- |
| Why does public HTTPS reach the wrong VM? | Show the omitted forward above and predict the floating IP translation. | Confirm the installed mapping and a matching connection, including whether any reply was seen. |
| [Can web-01 reach db-01 across VPCs?](network-map/return-path.png) | Show reciprocal static routes across the transit fabric. Mark the source guest route as assumed and the endpoint result as unknown. | Match both directions at the routers with the endpoint TCP handshake. Report transport success separately from database health. |
| [Why does a VIP take the backup path?](network-map/route-choice.png) | Follow `10.90.0.42/32` from a guest via edge-b to edge-a. Show the sender's advertisement and edge-a's BGP table. Predict that the /32 would beat a static /24 in the same table if installed. | A lookup at edge-a selects the /24 via edge-c. [Trace the advertisement](network-map/bgp-propagation.png) to the local BGP table and compare it with the missing kernel /32. Check route installation before blaming peer export. Stop at edge-c if downstream evidence is missing. |
| [Why is a recreated VM missing its address?](network-map/dhcp.png) | Compare the current VMI MAC to the IPAddress claim and rendered static reservation. Highlight the first mismatch. | Correlate dnsmasq's loaded host, Discover, Offer, Request, ACK or NAK, expiry and the guest IP. Distinguish no matching host from silence or missing guest reporting. |

## How the trace should work

1. **Build a scoped snapshot.** Keep the lightweight browse loader. On demand, resolve resources by cluster, kind, namespace, UID and NIC or attachment identity. Join claims by owner and pool, then verify MAC and network. Resolve router references across namespaces. Use addresses only as scoped candidates. Batch requests per authorized scope, deduplicate router and pool reads, and bound fan-out. Record per-source read outcomes before any helper converts errors to empty lists.
2. **Follow forwarding decisions.** Keep L2 adjacency, routing, BGP propagation, exposure and translation as separate relationships. Same-subnet traffic may bypass the router. Multi-homed guests require a route or an explicit assumption. Treat pod masquerade, service proxies, Tailscale and external networks as boundaries unless there is evidence for the next segment. Do not stitch clusters by matching CIDRs.
3. **Evaluate each router.** Use the rendered rules where available. Resolve applicable ingress translation before destination lookup. Inspect route rules and table, longest match within the selected table, next-hop validity, equal-cost alternatives, forwarding verdict and egress translation. Distinguish full floating IP SNAT from general masquerade. A BGP best path, kernel route and actual packet are different observations. Keep multiple candidates when inputs are incomplete. Detect repeated router/interface/tuple states and cap hops and branches.
4. **Explain a prefix in the opposite direction to traffic.** Follow guest speaker → local BGP table → per-peer export → remote import → remote BGP table → kernel. Preserve peer address for shared listen ranges. Display policy eligibility separately from observed export, receipt, selection and installation. Stop at the last supported stage. Never equate Established with prefix delivery.
5. **Compare by semantic key.** Diff a reservation by VPC, claim and MAC, a forward by router, public address, protocol and port, a route by table and prefix, and a BGP session by neighbor and peer address. Compare normalized unordered sets where order has no meaning. Preserve rule precedence. Show all affected flows for a discrepancy and give the smallest next check.

### Avoid false drift

| Comparison | Interpretation |
| --- | --- |
| Resource `metadata.generation` vs its own `status.observedGeneration` | Did the controller process this spec? Check its conditions for failure. Child objects have independent generations. |
| Desired resource vs rendered entry | Is the claim, route or rule present with the intended fields? Validate ownership and compare policy metadata generation with `Router.status.policyGeneration`. Retry across a changed snapshot before declaring an omission. |
| Rendered generation vs `status.agent.observedGeneration` | The latter is a string and can be reported while Pending or Error. Matching values mean seen. Check status, apply time, heartbeat and component errors. The last successful apply time may refer to an earlier document. |
| Successful apply vs installed state | A matching successful digest would establish which document ran. Only component readback can identify a missing rule or route. A learned route is dynamic. Compare BGP selection to kernel installation, never to a literal /32 in policy. |

The [appliance defaults](../internal/controller/router_appliance.go) use a 30-second heartbeat. The [controller](../internal/controller/router_controller.go) filters annotation-only changes and normally requeues a Ready router after 60 seconds. Show collection and read times separately. Treat mismatched generations as converging until sampled consistently. Mark a source stale after its expected reporting and projection window plus tolerance. If collection time is unknown, say so. Refresh the selected trace without silently moving a pinned snapshot.

## Telemetry priorities

| Priority | Producer and minimum addition | What an operator can learn |
| --- | --- | --- |
| First | Console joins the sources above, including an authorized, field-limited read of the relevant policy. Record coverage, resource versions and timestamps. | At what step does intent first differ from rendered configuration? |
| Next | Controller publishes a stable policy digest and per-object inclusion or exclusion reason. Agent reports last attempted and last successful generation and digest, appliance boot identity, per-component result, time and installed digest. | Was this version actually applied? Did one subsystem fail or later change? |
| Next | Agent supplies a bounded, flow-specific kernel lookup with ingress, source, destination, protocol, ports, relevant routing context, rule, table, prefix, route type, metric, output NIC, next hops and neighbor state. Collect guest routes separately where available. | Which path would this tuple take? Was the learned route installed? |
| Then | FRR supplies per-peer, per-prefix pre/post-policy evidence where available, path attributes, best/multipath flags, export, installation outcome, timestamps, collection errors and truncation. | Where did propagation stop? Which cause is actually known? |
| Then | dnsmasq supplies loaded reservation fingerprint, service/reload status, last exchange by interface and MAC, offered address, outcome and expiry. VMI/guest data retains provenance and sample age. | Was a lease delivered, and did the guest use it? |
| Then | Agent supplies ordered managed NAT and forwarding rules with stable IDs, counters and reset times. On demand, return only the matching connection's original/reply tuples, state and last seen time. | Did this connection use the expected translation? Counters alone cannot identify it. |
| Later | Optional, explicitly authorized endpoint checks with source NIC, tuple, time, result and latency. Correlate bounded observations at participating routers and the destination. | Did the selected service respond from this source? Report partial visibility for unmanaged hops. |

Every observation needs a source, subject UID, collection time, read time, scope, completeness and error state. Keep compact summaries in status. Fetch detailed evidence for the selected flow or prefix on demand with expiry, rate limits and audit. Avoid full RIB or connection dumps in ConfigMap annotations. Respect the caller's cluster identity and per-resource read scope. Filter shared-router data before returning it to the browser. Never return raw ConfigMaps, agent scripts, secret references or unrelated tenant flows. The [example tenant role](../deploy/controller/rbac/user-networking-example.yaml) does not grant policy ConfigMap reads. A controller-produced scoped projection is preferable to widening tenant access.

## Delivery and evaluation

1. **Read-only console view.** Implement the public mapping comparison, NIC/claim mismatch, agent freshness and cross-links. Test associated vs held addresses, unseen policy, duplicate private addresses, recreated VMI and a Ready router with an omitted rule.
2. **Route explanation.** Join static transit routes and existing BGP evidence. Test same-subnet bypass, a /32 over a /24, equal-cost branches, incomplete peer reports, namespace boundaries and asymmetric return. Show predictions until lookup evidence exists.
3. **Runtime verification.** Add digest and lookup first, then per-component observations by incident frequency. Test a failed apply with matching generations, stale data after reboot, a missing installed /32, and a connection persisting across policy changes.

In a usability test, ask operators to name the first disagreement, cite its source and state what remains unknown for each example. Track time to a correct explanation, page changes and false claims of reachability. A trace that ends honestly at a visibility boundary is a valid result.
