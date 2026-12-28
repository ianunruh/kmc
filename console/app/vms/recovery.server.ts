import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type {
  V1Job,
  V1ObjectMeta,
  V1PersistentVolumeClaim,
  V1PodList,
  V1SelfSubjectAccessReview,
} from "@kubernetes/client-node";
import { getClusterClients, k8sFetch } from "~/lib/k8s/clients.server";
import { KMC_MANAGED_BY, MANAGED_BY_LABEL } from "~/lib/k8s/constants";
import { getConsoleSshUser } from "./console-ssh-key.server";
import {
  FENCE,
  INTERRUPTED_AFTER_MS,
  RECOVERY,
  canCancelRecovery,
  recoveryActive,
  recoveryBlockReason,
  recoveryInProgress,
  recoveryState,
  type Recovery,
  type RecoveryAction,
} from "./recovery";
import { generateRootPassword, jobName, recoveryJob } from "./recovery-job.server";

export type Target = { cluster: string; namespace: string; name: string; uid: string };
type VM = {
  metadata: V1ObjectMeta;
  spec: {
    runStrategy?: string;
    template: {
      spec: {
        volumes: {
          name: string;
          dataVolume?: { name: string };
          persistentVolumeClaim?: { claimName: string };
        }[];
        nodeSelector?: Record<string, string>;
        accessCredentials?: unknown[];
      };
    };
  };
  status?: {
    printableStatus?: string;
    restoreInProgress?: string;
    snapshotInProgress?: string;
  };
};

export class RecoveryError extends Error {}

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new RecoveryError(message);
}

const changed = "The VM or disk changed. Refresh before starting recovery.";
const unavailable =
  "Recovery requires a standalone KMC VM with a dedicated Ubuntu root DataVolume.";
const invalidTarget = "Invalid recovery target.";

export function rootClaim(vm: VM, uid: string) {
  const m = vm.metadata;
  check(uid && m.uid === uid && m.resourceVersion && !m.deletionTimestamp, changed);
  check(
    recoveryBlockReason(m.labels ?? {}, m.annotations ?? {}) === null &&
      !m.ownerReferences?.length &&
      !vm.spec.template.spec.accessCredentials?.length,
    unavailable,
  );
  check(
    !vm.status?.restoreInProgress && !vm.status?.snapshotInProgress,
    "Wait for the snapshot or restore to finish.",
  );
  const claim = vm.spec.template.spec.volumes.find((v) => v.name === "root")?.dataVolume
    ?.name;
  check(claim && /^[a-z0-9][-a-z0-9.]*$/.test(claim), unavailable);
  return claim;
}

export function recoveryApi(target: Target) {
  const { cluster, namespace, name, uid } = target;
  check(
    [name, namespace].every((s) => /^[a-z0-9][-a-z0-9.]*$/.test(s)),
    invalidTarget,
  );
  const { kc } = getClusterClients(cluster);
  const core = "/api/v1/namespaces/" + namespace;
  const virt = "/apis/kubevirt.io/v1/namespaces/" + namespace;
  const vmPath = virt + "/virtualmachines/" + name;
  const jobs = "/apis/batch/v1/namespaces/" + namespace + "/jobs";
  // Use the request's impersonated kubeconfig throughout, including after the
  // response. Never forward Kubernetes errors that may contain Secret bodies.
  async function request<T>(
    path: string,
    method = "GET",
    body?: unknown,
    optional = false,
  ) {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const response = await k8sFetch(
      kc,
      path,
      {
        method,
        body: payload,
        // Node's HTTPS client otherwise omits the DELETE body (UID precondition).
        headers: payload
          ? {
              "Content-Type":
                method === "PATCH" ? "application/merge-patch+json" : "application/json",
              "Content-Length": String(Buffer.byteLength(payload)),
            }
          : undefined,
      },
      15000,
    );
    if (optional && response.status === 404) return null as T;
    check(
      response.ok,
      response.status === 403
        ? "You do not have permission to perform offline recovery."
        : response.status === 409
          ? changed
          : "Recovery request failed (HTTP " + response.status + ").",
    );
    return (await response.json()) as T;
  }
  return {
    target,
    async authorize() {
      const review = await request<V1SelfSubjectAccessReview>(
        "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews",
        "POST",
        {
          apiVersion: "authorization.k8s.io/v1",
          kind: "SelfSubjectAccessReview",
          spec: {
            resourceAttributes: {
              group: "kubevirt.io",
              resource: "virtualmachines",
              name,
              namespace,
              verb: "recover",
            },
          },
        },
      );
      check(review.status?.allowed, "You need recovery permission for this VM.");
    },
    vm: () => request<VM>(vmPath),
    async helperStatus(r: Recovery, jobUid: string) {
      const selector = encodeURIComponent(FENCE + "=" + r.id);
      const pods = await request<V1PodList>(core + "/pods?labelSelector=" + selector);
      const pod = pods.items.find(
        (p) =>
          !p.metadata?.deletionTimestamp &&
          p.metadata?.ownerReferences?.some(
            (ref) => ref.kind === "Job" && ref.uid === jobUid,
          ),
      );
      const state = pod?.status?.containerStatuses?.find(
        (c) => c.name === "recovery",
      )?.state;
      if (state?.running) return "running";
      if (
        ["ErrImagePull", "ImagePullBackOff", "InvalidImageName"].includes(
          state?.waiting?.reason ?? "",
        )
      )
        return "image-error";
      return "waiting";
    },
    async disk(claim: string) {
      const [pvc, dv, machines] = await Promise.all([
        request<V1PersistentVolumeClaim>(core + "/persistentvolumeclaims/" + claim),
        request<{
          metadata: V1ObjectMeta;
          status?: { phase?: string; claimName?: string };
        }>(
          "/apis/cdi.kubevirt.io/v1beta1/namespaces/" +
            namespace +
            "/datavolumes/" +
            claim,
        ),
        request<{ items: VM[] }>(virt + "/virtualmachines"),
      ]);
      const labels = dv.metadata.labels;
      check(
        labels?.[MANAGED_BY_LABEL] === KMC_MANAGED_BY &&
          labels?.["kubevirt.io/vm"] === name &&
          dv.status?.phase === "Succeeded" &&
          (!dv.status.claimName || dv.status.claimName === claim) &&
          !dv.metadata.deletionTimestamp &&
          pvc.metadata?.uid &&
          /^[a-f0-9-]{36}$/.test(pvc.metadata.uid) &&
          !pvc.metadata.deletionTimestamp &&
          pvc.status?.phase === "Bound" &&
          pvc.spec?.accessModes?.length === 1 &&
          ["ReadWriteOnce", "ReadWriteOncePod"].includes(pvc.spec.accessModes[0]),
        unavailable,
      );
      check(
        !machines.items.some(
          (m) =>
            m.metadata.uid !== uid &&
            m.spec.template.spec.volumes?.some(
              (v) =>
                v.dataVolume?.name === claim ||
                v.persistentVolumeClaim?.claimName === claim,
            ),
        ),
        "Another VM references this disk. Recovery requires exclusive access.",
      );
      return { uid: pvc.metadata.uid, block: pvc.spec.volumeMode === "Block" };
    },
    async idle(claim: string, helperUid?: string) {
      const [instance, pods] = await Promise.all([
        request(virt + "/virtualmachineinstances/" + name, "GET", undefined, true),
        request<V1PodList>(core + "/pods"),
      ]);
      return (
        !instance &&
        !pods.items.some(
          (p) =>
            !["Succeeded", "Failed"].includes(p.status?.phase ?? "") &&
            !(
              helperUid &&
              p.metadata?.ownerReferences?.some(
                (ref) => ref.kind === "Job" && ref.uid === helperUid,
              )
            ) &&
            p.spec?.volumes?.some((v) => v.persistentVolumeClaim?.claimName === claim),
        )
      );
    },
    async patch(vm: VM, r: Recovery) {
      const active = recoveryInProgress(r);
      return request<VM>(vmPath, "PATCH", {
        metadata: {
          uid,
          resourceVersion: vm.metadata.resourceVersion,
          annotations: { [RECOVERY]: JSON.stringify(r) },
        },
        // Block scheduling a concurrent external start while the helper owns the disk.
        spec: {
          runStrategy: r.phase === "succeeded" && r.restart ? "Always" : "Halted",
          template: { spec: { nodeSelector: { [FENCE]: active ? r.id : null } } },
        },
      });
    },
    job: (r: Recovery) =>
      request<V1Job | null>(jobs + "/" + jobName(r), "GET", undefined, true),
    createJob: (body: V1Job, dry = false) =>
      request<V1Job>(jobs + (dry ? "?dryRun=All" : ""), "POST", body),
    async createInput(r: Recovery, jobUid?: string, credential?: string) {
      await request(core + "/secrets" + (jobUid ? "" : "?dryRun=All"), "POST", {
        apiVersion: "v1",
        kind: "Secret",
        immutable: true,
        metadata: {
          name: "kmc-input-" + r.id,
          ownerReferences: jobUid
            ? [{ apiVersion: "batch/v1", kind: "Job", name: jobName(r), uid: jobUid }]
            : undefined,
        },
        stringData: { credential: credential ?? "preflight" },
      });
    },
    async removeJob(r: Recovery, jobUid: string) {
      await request(
        jobs + "/" + jobName(r),
        "DELETE",
        {
          preconditions: { uid: jobUid },
          propagationPolicy: r.phase === "cancelling" ? "Foreground" : "Background",
        },
        true,
      );
    },
  };
}

type Api = ReturnType<typeof recoveryApi>;

function audit(api: Api, actor: string, r: Recovery, phase: string) {
  // oxlint-disable-next-line no-console -- credential-free recovery audit events
  console.info(
    "[kmc:recovery]",
    JSON.stringify({ ...api.target, actor, action: r.action, operation: r.id, phase }),
  );
}

function checkLock(api: Api, vm: VM, r: Recovery) {
  const state = recoveryState(vm.metadata.annotations);
  check(
    rootClaim(vm, api.target.uid) === r.claim &&
      state?.id === r.id &&
      state.uid === api.target.uid &&
      state.pvcUid === r.pvcUid &&
      state.jobUid === r.jobUid &&
      state.claim === r.claim &&
      state.phase === r.phase &&
      vm.spec.runStrategy === "Halted" &&
      vm.spec.template.spec.nodeSelector?.[FENCE] === r.id,
    changed,
  );
}

async function lockedVm(api: Api, r: Recovery) {
  const vm = await api.vm();
  checkLock(api, vm, r);
  return vm;
}

function verifyJob(job: V1Job, r: Recovery) {
  const id = job.metadata?.uid;
  check(
    id &&
      (!r.jobUid || r.jobUid === id) &&
      job.metadata?.labels?.[FENCE] === r.id &&
      job.metadata.ownerReferences?.some(
        (o) => o.uid === r.uid && o.kind === "VirtualMachine",
      ),
    changed,
  );
  return id;
}

function jobResult(job: V1Job) {
  return job.status?.conditions?.find(
    (c) => c.status === "True" && (c.type === "Complete" || c.type === "Failed"),
  )?.type;
}

// Also usable after a console restart. Never unlock on an API error, active
// writer, or uncertain job outcome. An absent Job is treated as a failed edit.
async function finish(api: Api, actor: string, r: Recovery) {
  const current = await api.vm();
  const state = recoveryState(current.metadata.annotations);
  // Another request took over (including a cancellation) or already finished.
  if (state?.id !== r.id || state.phase !== r.phase) return true;
  checkLock(api, current, r);
  const job = await api.job(r);
  const cancelling = r.phase === "cancelling";
  let success = false;
  if (job) {
    const jobUid = verifyJob(job, r);
    if (cancelling) {
      check(r.jobUid === jobUid, changed);
      if (!job.metadata?.deletionTimestamp) await api.removeJob(r, jobUid);
      return false;
    }
    const terminal = jobResult(job);
    if (!terminal) return false;
    success = terminal === "Complete" && r.phase === "editing";
  }
  if (!(await api.idle(r.claim))) return false;
  const disk = await api.disk(r.claim);
  check(disk.uid === r.pvcUid, changed);
  const vm = await lockedVm(api, r);
  const phase = cancelling ? "cancelled" : success ? "succeeded" : "failed";
  await api.patch(vm, { ...r, phase });
  audit(api, actor, r, phase);
  // Job TTL also collects the owned Secret if this cleanup is interrupted.
  if (job)
    await api
      .removeJob(r, verifyJob(job, r))
      .catch(() => audit(api, actor, r, "cleanup-pending"));
  return true;
}

async function currentRecovery(api: Api, id: string) {
  await api.authorize();
  const vm = await api.vm();
  const r = recoveryState(vm.metadata.annotations);
  check(
    r &&
      r.id === id &&
      r.uid === api.target.uid &&
      recoveryActive(vm.metadata.annotations) &&
      /^[0-9a-f-]{36}$/.test(r.pvcUid),
    changed,
  );
  checkLock(api, vm, r);
  return { vm, r };
}

export async function finishInterrupted(api: Api, actor: string, id: string) {
  const { r } = await currentRecovery(api, id);
  check(Date.now() - r.started >= INTERRUPTED_AFTER_MS, changed);
  check(
    await finish(api, actor, r),
    "Recovery is still in progress or the disk is in use.",
  );
}

export async function cancelRecovery(api: Api, actor: string, id: string) {
  const { vm, r } = await currentRecovery(api, id);
  let cancelling: Recovery = { ...r, phase: "cancelling" };
  if (r.phase !== "cancelling") {
    check(
      canCancelRecovery(r),
      "The disk edit has started and can no longer be cancelled.",
    );
    check((await api.disk(r.claim)).uid === r.pvcUid, changed);
    const job = await api.job(r);
    // Don't race an in-flight create. While stopping, the worker must first
    // win a versioned transition to preparing before it can create a Job.
    if (r.phase === "preparing") {
      check(job, "The recovery job is starting. Try cancelling again in a moment.");
      const jobUid = verifyJob(job, r);
      // Only a Job using the startup gate can be safely cancelled.
      check(
        job.spec?.template.spec?.volumes?.some(
          (v) => v.secret?.secretName === "kmc-input-" + r.id && v.secret.optional,
        ),
        changed,
      );
      cancelling = { ...cancelling, jobUid };
    } else {
      check(!job, changed);
    }
    // This patch and the worker's transition to editing use the same VM
    // resourceVersion. Only the winner may delete the Job or supply the input.
    await api.patch(vm, cancelling);
    audit(api, actor, r, "cancelling");
  }
  if (!(await finish(api, actor, cancelling))) {
    void monitor(api, actor, cancelling);
  }
}

async function run(api: Api, actor: string, r: Recovery, job: V1Job, credential: string) {
  try {
    const stopBy = r.started + 120_000;
    while (!(await api.idle(r.claim))) {
      check(Date.now() < stopBy, "Shutdown timed out.");
      await lockedVm(api, r);
      await delay(2000);
    }
    check((await api.disk(r.claim)).uid === r.pvcUid, changed);
    const vm = await lockedVm(api, r);
    check(Date.now() < stopBy, "Shutdown timed out.");
    await api.patch(vm, { ...r, phase: "preparing" });
    r = { ...r, phase: "preparing" };
    const created = await api.createJob(job);
    const jobUid = verifyJob(created, r);
    // A pending Pod can become Running at any time. Its entrypoint waits
    // for the input Secret, so observing a slow pull is never the safety check.
    for (;;) {
      const status = await api.helperStatus(r, jobUid);
      if (status === "running") break;
      const waiting = await lockedVm(api, r);
      const pending = await api.job(r);
      check(pending && verifyJob(pending, r) === jobUid && !jobResult(pending), changed);
      check(Date.now() < r.started + 10 * 60_000, "Helper startup timed out.");
      if (status === "image-error" && !r.imagePullFailed) {
        const failedPull = { ...r, imagePullFailed: true, jobUid };
        await api.patch(waiting, failedPull);
        r = failedPull;
      }
      await delay(2000);
    }
    check(
      (await api.idle(r.claim, jobUid)) && (await api.disk(r.claim)).uid === r.pvcUid,
      changed,
    );
    const ready = await lockedVm(api, r);
    const editing: Recovery = {
      ...r,
      phase: "editing",
      imagePullFailed: undefined,
      jobUid,
    };
    await api.patch(ready, editing);
    r = editing;
    await api.createInput(r, jobUid, credential);
    audit(api, actor, r, "editing");
  } catch {
    const current = await api.vm().catch(() => null);
    const state = recoveryState(current?.metadata.annotations);
    if (
      state?.id === r.id &&
      (state.phase === "cancelling" || state.phase === "cancelled")
    )
      return;
    audit(api, actor, r, "setup-failed");
  }
  await monitor(api, actor, r);
}

async function monitor(api: Api, actor: string, r: Recovery) {
  // Wait for a terminal Job and PVC release even on an ambiguous create error.
  const deadline =
    r.phase === "cancelling" ? Date.now() + 120_000 : r.started + 11 * 60_000;
  while (Date.now() < deadline) {
    try {
      if (await finish(api, actor, r)) return;
    } catch {
      // Fail closed during transient outages. Manual finalization repeats the checks.
    }
    await delay(3000);
  }
  audit(api, actor, r, "needs-review");
}

export async function beginRecovery(
  api: Api,
  actor: string,
  action: RecoveryAction,
  key?: string,
) {
  await api.authorize();
  const vm = await api.vm();
  const { name, uid } = api.target;
  const claim = rootClaim(vm, uid);
  const restart =
    vm.spec.runStrategy === "Always" && vm.status?.printableStatus === "Running";
  check(
    restart ||
      (vm.spec.runStrategy === "Halted" && vm.status?.printableStatus === "Stopped"),
    "Recovery requires a running Always VM or a stopped Halted VM.",
  );
  check(
    !recoveryActive(vm.metadata.annotations) &&
      !vm.spec.template.spec.nodeSelector?.[FENCE],
    "Recovery is already active.",
  );
  const disk = await api.disk(claim);
  const user = getConsoleSshUser();
  check(
    action === "reset-root" ||
      (action === "add-key" &&
        key &&
        user !== "root" &&
        /^[a-z_][a-z0-9_-]{0,31}$/.test(user)),
    "Choose a valid SSH public key and a non-root guest account.",
  );
  const r: Recovery = {
    id: randomBytes(16).toString("hex"),
    uid,
    claim,
    pvcUid: disk.uid,
    action,
    restart,
    started: Date.now(),
    phase: "stopping",
  };
  check(!(await api.job(r)), "A recovery Job already exists for this disk.");
  const input =
    action === "reset-root"
      ? await generateRootPassword()
      : { credential: key!, password: undefined };
  const job = recoveryJob(name, r, disk.block, user, input.credential);
  const [idle] = await Promise.all([
    api.idle(claim),
    api.createJob(job, true),
    api.createInput(r),
  ]);
  check(restart || idle, "The root disk is still in use.");
  // Compare-and-swap the VM identity and version together with the halt and fence.
  await api.patch(vm, r);
  audit(api, actor, r, "stopping");
  void run(api, actor, r, job, input.credential).catch(() =>
    audit(api, actor, r, "needs-review"),
  );
  return { id: r.id, uid, password: input.password };
}
