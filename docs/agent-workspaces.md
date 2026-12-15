# Agent workspaces for KMC

**Design proposal · December 2026**

**Connect a project once. Start work from a new Codex chat.** Keep a developer's existing Dev Box as their personal Codex host. For everyday work, give parallel chats separate Git worktrees. For jobs that need an independent disk, network or lifetime, let a chat request a leased KubeVirt VM from the same project. KMC owns provisioning and cleanup. Codex remains the place to ask, follow up and review.

## Starting from Codex

**One-time setup.** On a Dev Box, choose **Connect to Codex**. Adopt an existing installation or offer a Codex-ready image. Check the remote login shell, repository and private SSH path. Provide a concrete SSH alias with a stable address. A [Codex connection link](https://learn.chatgpt.com/docs/reference/commands#deep-links) can add an existing alias, for example `codex://settings/connections/ssh/add?name=kmc-dev`. The user enables it, [authenticates on the Dev Box](https://learn.chatgpt.com/docs/environments/dev-box) and saves the repository folder once. Skip these steps for an already connected box.

Save a KMC project profile with the repository, preferred base ref, trusted image, setup, network, optional service presets, maximum cost and lifetime. Install the KMC skill and Model Context Protocol (MCP) connection on the trusted host once. An owner can preauthorize runs inside these limits. No per-chat choice of cluster, VM name, SSH keys or credentials.

| In the saved Codex project | What happens | Isolation |
| --- | --- | --- |
| New chat → Worktree → “Fix pagination.” | Codex creates a [remote working copy](https://learn.chatgpt.com/docs/environments/git-worktrees). Normal editing, shell, review and follow-ups stay in Codex. | Separate working files. The same user, Git metadata, host, ports and credentials remain shared. Suitable for trusted changes. |
| “Work on this in KMC with fresh Postgres.” | The proposed KMC skill sends the pinned base and any explicitly selected edits to an isolated VM. The same Codex chat uses workspace tools to read, edit and test there. Ask for just a test run to keep editing on the Dev Box. | The VM has its own disk and services. The chat still has its usual Dev Box permissions. A skill cannot enforce exclusive use of remote tools. |
| “Have KMC fix pagination overnight and leave me a patch.” | A proposed background run gets a fresh VM and an independent agent session. The chat receives a run ID immediately. The owner can close the client and later ask for status, changes or a follow-up. | The worker operates exclusively on the disposable checkout. It receives neither the developer's home directory nor their Codex login. |

**Native integration limit.** The documented [SSH and handoff flow](https://learn.chatgpt.com/docs/remote-connections#hand-off-a-chat-between-hosts) targets a saved project on a connected host. The [new-chat links](https://learn.chatgpt.com/docs/reference/commands#chats) describe local chats. There is no documented KMC provider slot in the Cloud picker or per-chat SSH routing hook. Never point one SSH alias at a different VM on each connection. Reconnects and simultaneous chats need a stable host. For native work on a separate machine today, save a second personal Dev Box for the same repository and use handoff from the local project.

**How to bridge an isolated run.** Offer one high-level MCP operation, `kmc_run(project, task, mode, base, requestId)`, with defaults supplied by the project. Bind the returned run ID to the originating chat and worktree. A repeat with the same request ID reconnects. Keep follow-up, status, cancel and collect operations small. Use a trusted [Codex hook](https://learn.chatgpt.com/docs/hooks) only as an optional source of session ID and working directory after verifying behavior on SSH. A hook is neither authorization nor a reliable deletion trigger.

For tests, the worker only needs a command runner. For unattended coding, evaluate the [Agents API self-hosted sandbox](https://developers.openai.com/api/docs/guides/agents-api/environments/self-hosted). KMC would create and track a separate API session and run its `codex exec-server` in the VM with the restricted executor credential and approved outbound connectivity. Keep the application key outside. This requires separate API access and budget. The worker does not automatically appear as a native Codex chat. The original chat can retrieve the result through KMC. An MCP call alone cannot keep an agent loop running after its client goes away.

**Return to review.** Preserve the base SHA, input diff digest, result diff, logs and test summary before releasing compute. “Bring this back” checks the originating worktree is still at the expected base and input state, then applies only the worker's changes for native review. On conflict, offer a fresh review branch or a patch. Never overwrite unrelated edits. The run ID outlives the VM through the export retention window. After expiry a follow-up can start a new run from the base and saved patch, with fresh services.

**Latency target.** Keep ordinary new chats independent of VM provisioning. Acknowledge an isolated request with a run ID within two seconds, then report checkout, service and test progress in the chat on request. Measure time to first command before paying for a warm pool. If boot dominates, maintain a small reserve of clean, unassigned guests. Assign each once and destroy it on release. Never pool a signed-in Dev Box or restore a previous user's disk.

## Managing isolated workspaces in KMC

The remaining design covers isolated jobs. These console controls also serve as the advanced path for developers who want to customize or inspect a run. An approved project supplies the same values automatically for the chat flow.

Put **Workspaces** beside **Dev Boxes** under Compute. Keep existing Dev Boxes and their access paths unchanged. A developer can start a workspace from a Dev Box's repository metadata, with a fresh disk and a separate identity. Copying someone's home directory would also copy their credentials and local state.

1. **Create.** Choose a project and cluster, repository and branch, tag, PR or commit. Show the resolved SHA and trust level. Pick an approved image/size, optional Postgres and bucket, and a lifetime. A review screen lists allowed destinations, capabilities, resource totals including service storage, stop behavior and the exact access cutoff. No SSH key required.
2. **Delegate.** On first use, copy the KMC MCP endpoint into the agent client and sign in via OAuth. In KMC, select the connected client and grant read, edit, command execution and patch export for this task. Show that command execution can read the checkout and use the attached services. The client receives a workspace ID and console link. The owner can also approve a reusable template for agent-initiated creates with a concurrency and time budget. Each use still checks access and quota.
3. **Follow.** `/workspaces` shows owner, agent, repo@SHA, cluster, phase, last real activity and time remaining. `/workspaces/:cluster/:namespace/:name` shows progress through policy, disk, boot, checkout and service checks. Distinguish “VM running” from “ready for commands.” Show a failed step, sanitized reason and recovery action, for example “Ref moved before approval · Review new commit.”
4. **Review.** In **Changes**, compare against the original SHA, inspect test results and omitted files, and save a patch. **Activity** shows who ran what, cancellation and policy decisions. **Resources** shows the VM, storage, network and service costs in allocated units. **Recovery** explains what a restore will replace. Only authorized operators get underlying resource links.
5. **Take over or finish.** Takeover revokes the writer, ends its processes and opens a human terminal in the same checkout. Finishing exports a selected diff, releases the writer and stops the VM. A later, separately approved action can publish that exact patch to a new branch and open a draft PR. Deleting an environment previews the disks, snapshots and data that will be lost.

For example, a developer delegates a pagination fix at `acme/catalog@8b31a2e` with a scratch database. The agent runs a test, edits two files, reruns it and saves a patch. The developer can restore the original disk to try another approach. The saved patch is still available, and the database still contains the test rows. The UI offers a separate **Reset test data** action with its own confirmation.

## Where the design fits

| Existing KMC behavior | Design consequence |
| --- | --- |
| [Dev Box creation](../console/app/devboxes/devboxes.server.ts) selects a golden PVC, writes user data, creates a labeled VM and provisions [access companions](../console/app/devboxes/access.server.ts). [Cloud-init](../console/app/vms/cloud-init.ts) clones a public HTTPS URL and touches a local ready file. | Reuse the catalog, presets and access UX. A console request cannot supervise an unattended task. Give workspaces a controller, a verified checkout result and a private access path. |
| [VM creation and deletion](../console/app/vms/vms.server.ts) manage standalone DataVolumes explicitly. The [router reconciler](../internal/controller/router_controller.go) and [appliance builder](../internal/controller/router_appliance.go) already handle status, finalizers, guest bootstrap and KubeVirt resources in Go. | Follow the reconciler pattern. Own the root DataVolume explicitly so it survives a stop and is tracked through partial failure. Do not copy the router's guest Kubernetes token. |
| [Request actors](../console/app/lib/auth/actor.server.ts) map GitHub sessions to Kubernetes users and groups. The [browser terminal](../console/app/vms/ssh-console-ws.server.ts) uses a KubeVirt tunnel and a platform SSH key. | Reuse the identity mapping and tunnel mechanics. Give the workspace broker an independent authority check and short-lived SSH identities. The existing VM owner annotation is display metadata. |
| [VM IPAM](../internal/controller/virtualmachine_ipam.go), [PostgreSQL](../console/app/databases/template.server.ts), [object storage](../console/app/object-storage/template.server.ts) and [snapshots](../console/app/snapshots/snapshots.server.ts) already speak the relevant APIs. | Keep each operator responsible for its resources. Add workspace ownership, policy, readiness checks and deletion verification around them. |

### Control and execution

```mermaid
flowchart TB
    H[Developer in KMC] --> A[Workspace API]
    M[External coding agent] -->|Scoped MCP tools| A
    A -->|Validated intent| W[AgentWorkspace in selected cluster]
    W --> C[Go workspace reconciler]
    C -->|Owns| P[Network policy and storage]
    C -->|Owns| V[KubeVirt VM]
    C -->|Optional| S[CNPG and bucket claim]
    A -->|Authorized session| B[Cluster session broker]
    B -->|KubeVirt tunnel| V
    G[Git provider] -->|Pinned source via broker| B
    V -->|Scoped service access| S
    B -->|Reviewed output| E[Private patch export]
```

- **Workspace API.** Put one application service behind React Router actions and an MCP adapter. It authorizes each action, resolves allowed inputs, records approvals and issues operation IDs. The Go controller remains authoritative after a browser closes or a client retries. Do not call `createDevBox` from a tool or expose generic cluster operations.
- **Per-cluster reconciler.** Use controller-runtime in this repo with a dedicated service account and a separate deployment so workspace permissions and failures stay isolated from routing. It watches workspace and child state, persists conditions and schedules deadline checks. Render VM manifests in Go. Test parity with the console's image, preference, disk and NIC conventions using fixtures.
- **Session broker.** A small trusted service in the selected cluster owns guest connections, one active writer per workspace, command IDs and bounded output. It can connect only to managed VMIs in approved namespaces. The API reaches the broker over mutually authenticated TLS at a configured cluster endpoint. The broker verifies a short-lived authorization bound to its own cluster, workspace UID, grant, operation and writer generation. The VM contains a versioned helper for checkout, command process groups, file transfer and diff capture. Treat every response from the guest as untrusted.

Initially the Git adapter can run in the broker and the MCP endpoint in the console server. In background mode a durable KMC worker owns the external agent session and consumes its events. The VM executor takes the writer lease exclusively. Disable other command writers until cancellation or takeover is confirmed.

### One durable object per task

Proposed server-rendered intent, shown after authorization and ref resolution. Cluster selection determines which API server receives it. The service fields illustrate a later phase.

```yaml
apiVersion: kmc.ianunruh.com/v1alpha1
kind: AgentWorkspace
metadata:
  namespace: catalog-agents
  name: pagination-7fd2
spec:
  ownerRef: github-user-1042
  profile: go-small-v1
  source:
    repository: github.com/acme/catalog
    requestedRef: refs/heads/main
    commit: "8b31a2e7a323bc07e92534cd517af67e605bb510"
  services:
    postgres: { version: "17", size: small }
    bucket: { purpose: test-fixtures }
  power: Running
  idleStopAfter: 30m
  expiresAt: "2026-12-14T20:00:00Z"
```

The API stamps an immutable owner from a stable provider subject, adding that subject to the current session mapping. Project policy fixes the versioned profile's image PVC UID, toolchain, size limits, storage class, service presets, network and maximum lifetime. Persist resolved values and the approved policy revision. Recheck revocations even for pinned profiles. Reject arbitrary manifests, Secret names, tokenized URLs, free-form cloud-init and changes to source or owner. A new source means a fresh workspace.

`status` includes `observedGeneration`, phase, effective expiry, last activity, VM/VMI and volume UIDs, actual checkout SHA, service references, latest operation ID and typed conditions with reasons. **Ready** requires policy applied, disk bound, VMI live, helper connected, original checkout verified and required services usable. A missing or stale guest connection blocks new commands. Never put transcripts, prompts or credential material in the CR, labels or Events.

Use UID-derived child names, `kmc.ianunruh.com/resource=agent-workspace` and a workspace UID label on the VM **and its pod template**. Use controller owner references on direct children in the same namespace. Preserve downstream operators' ownership of PVCs, Pods and Secrets. Check owner UIDs before adoption or deletion. A name collision is an error. Guard generic VM, disk, exposure and snapshot actions on these children in the UI and at the authorization boundary.

Keep task prompts and command payloads off the reconciliation path. For the pilot, use a Kubernetes Lease per workspace for writer identity and a monotonically increasing generation. Store bounded grant and operation records in API-owned ConfigMaps in a restricted control namespace. Use conditional writes, deterministic request keys and explicit retention there. The broker owns the live output buffer. A reconnect can lose old output and must report that gap. An operation record survives the loss of that buffer.

## Getting code in and changes out

1. **Resolve before spending.** Accept a canonical provider/repo ID and typed ref. Validate project access and provider access independently. Resolve to a full SHA once and include it in the approved plan. Pin the PR head and flag forks as untrusted. Detect a changed plan at approval, then always provision the approved commit. Reject unsupported hosts, credentials in URLs, redirects outside the provider and ambiguous refs.
2. **Boot cleanly.** Clone a versioned, prebuilt image via CDI. Include Git, the guest helper, QEMU guest agent, SSH and the selected toolchain. Use cloud-init only for public trust material and workspace identity. Skip platform/user keys, personal Git identity, Docker group membership and code-server by default. Any root-capable profile needs its own review.
3. **Stage source.** In an isolated broker worker, fetch the approved ref and build a size-limited Git bundle without checking out files or running repository hooks. For private repos, use a [GitHub App installation token](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app) restricted to one repository and read-only contents. Keep it in the worker, separate from KMC login. Transfer the bundle, verify the commit inside the VM and create `agent/<uid>` at `/work/repo`. Use argument arrays and a clean Git config. Disable submodules, LFS downloads, hooks and automatic repository setup initially.
4. **Prepare once.** Record a checkout marker containing the workspace UID and base SHA after successful import. Retry only an incomplete, clearly owned staging area. Preserve a dirty worktree and agent commits on reboot. Fail closed if the disk or base identity is ambiguous. Run user-approved setup and tests as an unprivileged guest user with a timeout, even for trusted repos.
5. **Export explicitly.** Show committed, staged, unstaged and untracked changes relative to the pinned base. Let the owner exclude generated files, report skipped binary/large files and scan for likely secrets. An export captures selected files, base SHA, digest and test summary. Store it encrypted in a separate owner-only artifact store with its own proposed 24-hour retention. In the pilot, offer direct patch download instead. Unsaved edits disappear on deletion.

Publishing is a separate provider-side operation. Reauthorize the human, bind approval to the repository, base, exact patch digest and new branch, and verify the patch in a disposable worker without running its code. Use a separate write identity and repository rules. No force-push, protected branch update, auto-merge or agent approval of its own changes. Show the resulting PR and its CI implications. Treat output and test claims as evidence for review, never proof of trustworthy code.

## Isolation and credentials

**Assume the agent or any dependency can take over the guest.** Cluster administrators, KMC's control services and the hypervisor remain trusted. Start with operator-provisioned project namespaces reserved for workspaces. Give them a separate opt-in label and omit the general `kmc.ianunruh.com/vm-allowed` picker label. Limit each namespace to one workspace, including stopped workspaces, until cleanup completes. Scale concurrency through additional prepared namespaces first. This avoids namespace-admin rights for the reconciler and [cross-namespace ownership](https://kubernetes.io/docs/concepts/overview/working-with-objects/owners-dependents/).

- **Authorize both paths.** Require a logged-in actor. Reuse KMC's impersonation mapping for project permission checks, for example a SelfSubjectAccessReview for a custom `use` verb on `agentworkspaces`. Check owner or explicit delegation, action, cluster, namespace, UID and deadline too. Only a restricted API writer persists validated intent. Deny direct tenant CRUD on the CR and children, Secret reads, raw console/port-forward and policy changes. Enforce profile and namespace limits again in admission and reconciliation. Disable remote MCP in local kubeconfig mode.
- **Constrain resources.** Preinstall namespace default-deny policies and ResourceQuota for CPU, memory, PVCs, bytes and object counts. Reserve quota for CDI and operator overhead. Limit creates, concurrent sessions, command time, network volume and retained artifacts per project. Route untrusted workloads to an approved node pool. No host disks, device passthrough, shared writable caches, guest service-account token or kubeconfig.
- **Keep the guest private.** Use only KubeVirt's masquerade pod NIC initially. Permit the measured management path, a constrained resolver if needed, a read-only package mirror and the workspace's own service proxies. Deny general Internet, other workloads, the API server, metadata and node services. Validate both directions, IPv4/IPv6 and established flows on the target CNI. [NetworkPolicy has node and connection limitations](https://kubernetes.io/docs/concepts/services-networking/network-policies/). Require host-level enforcement and proxy controls where necessary. Disable a profile when isolation cannot be demonstrated.
- **Broker access.** Reuse [VMI port forwarding](https://kubevirt.io/user-guide/user_workloads/accessing_virtual_machines/) for low-volume SSH, bound to the live VMI UID. Pin the host key on trusted first boot before handing over source. Trust a workspace-specific SSH certificate principal in the guest. Issue short-lived client certificates to the broker, with no agent forwarding or arbitrary tunnels. Close sessions actively on revocation. Cap bundle sizes and measure API-server load before scaling transfers.
- **Expand networking deliberately.** No default MetalLB SSH Service, HTTPRoute, floating IP, port forward, Tailscale access or transit. For previews, use an expiring ClusterIP and HTTPRoute with Envoy authorization for the owner and named reviewers. Verify policy before publishing, strip upstream auth and isolate preview origins. For multi-VM tests, consider a dedicated VPC/VLAN and RouterAttachment with existing DHCP/IPAddress reconciliation. Require separate controls on the Multus path and at the router before enabling it. A shared router can connect multiple VPCs.

### Managed services

| Requested resource | Readiness and access | Stop, restore and expiry |
| --- | --- | --- |
| PostgreSQL | One small CloudNativePG Cluster per workspace with synthetic fixtures. Explicitly disable superuser access, which the console template currently enables. A per-workspace proxy uses the [application identity](https://cloudnative-pg.io/docs/1.25/applications/) against the read/write service. Probe a query. | Revoke guest access on stop. The database continues consuming resources. Disk restore leaves its data unchanged. On expiry delete the owned Cluster and verify associated storage is gone. |
| S3-compatible fixtures | One generated ObjectBucketClaim. Wait for Bound, the connection ConfigMap and Secret, then probe a scoped operation. A proxy holds the provider keys and restricts methods, bytes and bucket. | Cut sessions on stop. Reset data separately. Require a tested [deleting storage class](https://rook.io/docs/rook/latest/Storage-Configuration/Object-Storage-RGW/ceph-object-bucket-claim/) and verify bucket removal, including nonempty buckets, before declaring cleanup complete. |

Expose local endpoints and short-lived proxy grants in guest memory. Assume a process can copy any material it sees. Bind grants to the workspace and session generation, enforce deadlines at the proxy and invalidate them on stop, restore, takeover or deletion. Exclude production datasets and shared credentials. Later, an explicitly bound existing service would need independent authorization, a revocable role and **detach-only** cleanup.

## Lifecycle and recovery

Keep three independent clocks. These are proposed pilot defaults, configurable downward by project policy.

| Clock | Trigger | Effect |
| --- | --- | --- |
| Writer lease | 2 minutes without authenticated renewal | Fence the old writer by incrementing a session generation. Cancel its command group and confirm exit before granting another writer. If uncertain, halt the VM first. |
| Idle stop | 30 minutes without accepted edits, human input or bounded active commands | Revoke access, set KubeVirt [run strategy](https://kubevirt.io/user-guide/compute/run_strategies/) to `Halted` and wait for VMI exit. Preserve disk and services. Polls, heartbeats and background daemons cannot keep it running. |
| Hard expiry | 4 hours from creation by default, including provisioning and stopped time | Warn at 15 minutes remaining. Only an authorized human can extend before expiry, up to 24 hours total. Expiry overrides every operation. No renewal by activity, restart or restore. |

Use `Pending → Provisioning → Ready ⇄ Stopped`, with `Failed`, `Restoring` and `Deleting` visible. Represent a busy command separately from readiness. Stopping during provisioning prevents a subsequent boot. Persist an idle stop as a change to desired power so the next reconcile cannot undo it. Resume verifies disk identity, policy, connection and service health, then requires a fresh session. A failed checkout stays inspectable through sanitized diagnostics until retry or expiry. Never silently create a blank replacement for lost work.

**Deadline enforcement.** Persist the absolute UTC deadline. Requeue at the next deadline even on failed or stopped workspaces, rescan on startup and periodically sweep for overdue objects. Check deletion and expiry before creating children or admitting any operation. The broker and proxies independently cap grants, close live connections and reject stale requests even if reconciliation stalls. A controller or cluster outage can delay actual VM shutdown and reclamation. Show **Access expired · cleanup pending** until removal is verified. Keep a sanitized completion receipt outside the deleted CR for the owner and audit log.

**Cleanup.** Install a [finalizer](https://kubernetes.io/docs/concepts/overview/working-with-objects/finalizers/) before provisioning. Manual delete, expiry and unrecoverable partial creation use the same idempotent path.

1. Fence sessions, revoke grants, close ingress and prevent further boots. Halt the VM and resolve in-flight snapshot or restore operations without allowing a restart.
2. Remove owned snapshots and restores, VM, standalone DataVolumes, bootstrap resources, service proxies and scratch services. Verify dependent PVCs, snapshot content and external buckets are reclaimed. For future VPCs, release VM claims and detach before removing owned networks. Explicitly clean cross-namespace companions such as Dex clients.
3. Leave project policies, base images, independently saved exports and shared infrastructure intact. Keep isolation rules until compute is gone. Treat absent children as success, retry provider errors with backoff and report `CleanupBlocked` with resource identity. Release the finalizer only after verification. A periodic orphan check compares controller inventory with live UIDs and flags uncertain ownership for review.

### Checkpoints

Start with **offline, same-workspace checkpoints**. Stop, wait for VMI exit, request a `VirtualMachineSnapshot` and verify `readyToUse` **and inclusion of every expected disk**. Gate by tested CSI driver and matching VolumeSnapshotClass on each cluster. Keep at most two checkpoints within the workspace TTL. Reuse the Storage tab's status conventions, avoiding a per-workspace snapshot CronJob. Treat snapshots like source code and credentials, since guest processes may write either to disk.

To restore, show the diff at risk and offer export. Require owner confirmation for a specific workspace UID, snapshot UID and generation. Lock out writers, stop, revoke grants and recheck compatibility. Use KMC's existing `StopTarget` and `InPlace` semantics. [KubeVirt can replace PVCs during restore](https://kubevirt.io/user-guide/storage/snapshot_restore_api/). Reconcile new volume UIDs, ownership, network policy and bootstrap references before any boot. Leave the VM stopped on failure. On success resume only on request with fresh credentials and the original expiry. No RAM, active commands, external database, bucket or PR state is rolled back. Defer forks until new identities and disks can be proven independent. A clean clone plus patch replay covers most parallel attempts.

## MCP contract

Expose a separate authenticated `/mcp` endpoint over [Streamable HTTP](https://modelcontextprotocol.io/specification/latest/basic/transports). Use [OAuth protected resource discovery and audience checks](https://modelcontextprotocol.io/specification/latest/basic/authorization), validate issuer, client, scopes and expiry, and map the subject to the same project permissions as the console. Delegations are revocable server records binding owner, agent client, workspace UID, verbs and deadline. Grant only the intersection of current owner rights, project policy, token scopes and explicit delegation. A workspace ID is a locator. It grants no rights. Never forward an MCP token to GitHub, Kubernetes or the guest.

| Tools, grouped by capability | Behavior |
| --- | --- |
| `workspace_plan`, `workspace_create` | Return resolved commit, cost in resources, effective policy, risks and plan digest. Create only under a matching owner approval or bounded standing grant. Return immediately with workspace ID, phase and console link. |
| `workspace_list`, `workspace_get`, `workspace_events` | Filter server-side by actor and grant. Return conditions, expiry, action availability and a cursor. Redact errors and mark guest content untrusted. |
| `workspace_acquire`, `workspace_renew`, `workspace_release` | Issue and fence a single writer lease. Multiple readers can inspect approved results. Release leaves the checkout for inspection. |
| `workspace_read`, `workspace_apply_patch`, `workspace_exec` | Use workspace-relative file tools and expected file hashes. Run argv in the guest under a separate execution grant with a maximum runtime. Treat exec as full control of the unprivileged guest account, including its service access. |
| `workspace_output`, `workspace_cancel`, `workspace_diff`, `workspace_export` | Return bounded, cursor-based stdout/stderr, exit code, truncation flags and patch digest. Command cancellation targets the process group. Export only to the owner's authorized destination. |
| `workspace_stop`, `workspace_resume`, `workspace_snapshot` | Require explicit grants. Return operation IDs. Restore, destroy, extend, publish and widen network access stay human-only in the initial design. |

Example interaction for an agent with an existing grant. IDs and hashes are abbreviated.

```text
workspace_get(id=w7)                                    → Ready, base=8b31a2e, expiresAt=20:00Z
workspace_acquire(id=w7, requestId=a1)                  → lease=l3, generation=3
workspace_exec(id=w7, lease=l3, requestId=t1,
  argv=["go","test","./..."], timeoutSeconds=90)        → operation=op9
workspace_output(id=w7, operation=op9, cursor=0)         → complete, exitCode=1, nextCursor=819
workspace_apply_patch(id=w7, lease=l3, requestId=p1,
  expectedHashes={…}, patch="…")                         → changed=["page.go","page_test.go"]
workspace_renew(id=w7, lease=l3, requestId=k1)           → renewed, generation=3
workspace_exec(id=w7, lease=l3, requestId=t2,
  argv=["go","test","./..."], timeoutSeconds=90)        → operation=op10
workspace_output(id=w7, operation=op10, cursor=0)        → complete, exitCode=0
workspace_diff(id=w7)                                   → digest=d8, base=8b31a2e
workspace_export(id=w7, lease=l3, requestId=e1,
  expectedDigest=d8)                                    → export=x4
workspace_release(id=w7, lease=l3, requestId=r1)         → released
```

Use strict [tool schemas and structured results](https://modelcontextprotocol.io/specification/latest/server/tools). Persist a bounded operation ledger keyed by principal, target UID (project for create), verb and request ID. An identical retry returns the same result. A payload change conflicts. Serialize power, restore and checkout changes with resource-version checks. After disconnect, reattach by ID. If execution cannot be reconciled, report `OutcomeUnknown` and require a decision before retrying. Never replay arbitrary commands automatically. Audit subject, agent, grant, workspace UID, operation, policy revision, timestamps and outcome. Keep raw arguments, outputs and patches out of ordinary logs.

## Incremental delivery

| Slice | Implementation | Exit test |
| --- | --- | --- |
| 0a · Keep today's workflow | Add the Codex connection helper and saved project profile to Dev Boxes. Try two native worktrees on one existing box. | Start two independent chats, edit the same file in each, reconnect and review both diffs without opening KMC. |
| 0b · Prove the boundaries | In a disposable homelab namespace, exercise CDI cloning, guest SSH through KubeVirt, policy enforcement, quota, an offline snapshot and disk cleanup. Measure cold start, transfer size and deletion latency. | Demonstrate denied peer, metadata, node and API access while management works. Recover an edited file and verify zero leftover disks. Keep failing capabilities disabled. |
| 1 · Owner-operated workspace | Add `api/v1alpha1/agentworkspace_types.go`, dedicated Go manager/reconciler, pinned public checkout, browser terminal, patch download and expiry. Add `console/app/workspaces/` and register routes in [routes.ts](../console/app/routes.ts) and [Compute navigation](../console/app/shell/app-chrome.tsx). | A console restart during clone produces one checkout. A dirty file survives stop/start. Expiry during failed boot and controller restart reclaims every child. |
| 2 · Codex pilot | Add the KMC skill and MCP tools for one-command isolated tests from a worktree. Implement delegation, idempotent create from a saved profile, writer fencing, async commands, patch tools, audit and takeover. | Test a local edit in an isolated VM with no console visit. Repeat a timed-out call without double execution. Deny a second writer, stale lease, wrong owner and expired grant. |
| 3a · Private projects and data | Add GitHub App reads, approved setup, scoped package mirrors, encrypted exports, then CNPG and OBC adapters independently. | Prove no Git or service provider tokens appear in guest files, logs or snapshots. Rotate grants, verify cross-workspace denials and recover from partial provisioning and a nonempty bucket. |
| 3b · Unattended coding | Add durable background execution, budget limits, an approval queue and result import to the originating worktree. | Close the desktop app mid-run, reconnect, retrieve the patch after VM deletion and confirm a conflicting local edit is preserved. |
| 4 · Recovery and sharing | Enable verified checkpoints and restore, test-data reset and human-approved draft PR publication. Add private previews and VPC topologies only for demonstrated workloads. | Restore with changed PVC UIDs, unchanged external data and invalid old credentials. Race expiry against restore. Reject a changed patch after approval. Verify preview teardown. |

**Rollout.** Deploy only through `kcloud-ops`. For each future CRD change run `make generate`, copy generated YAML from `deploy/controller/crds/` to `../kcloud-ops/k8s/kmc-controller/base/crds/` and register each new file in `../kcloud-ops/k8s/kmc-controller/base/kustomization.yaml` in the same change set. Review generated RBAC separately so the networking manager does not inherit workspace access. Roll out CRDs, policies, scoped service accounts and controllers before exposing console or MCP features. The ops checkout has KubeVirt, CDI, Calico and Ceph snapshot manifests. Validate the live combination before enabling each cluster.

Track time to first successful command, failure by provisioning step, idle savings, outstanding grants, denied calls, storage held after stop, overdue workspaces and oldest blocked deletion. Test deadlines with a fake clock, controller restarts with integration tests and isolation with real VM pairs. Roll back by disabling new admissions and grants while keeping revocation and cleanup running until the inventory drains.

**Decisions before expanding the pilot.** Measure whether the API tunnel can handle typical repositories, whether prepared namespaces provide enough parallelism and how long owners actually need patch exports. Those results determine when to add a dedicated transfer service, dynamic namespace allocation or longer retention.
