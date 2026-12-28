import {
  CAPI_LABEL_CLUSTER_NAME,
  KMC_ANN_CODEX,
  KMC_LABEL_RESOURCE,
  KMC_LABEL_ROLE,
  KMC_MANAGED_BY,
  KMC_RESOURCE_DEVBOX,
  KMC_ROLE_ROUTER,
  MANAGED_BY_LABEL,
} from "~/lib/k8s/constants";

export const RECOVERY = "kmc.ianunruh.com/recovery";
export const FENCE = "kmc.ianunruh.com/recovery-id";
export const INTERRUPTED_AFTER_MS = 12 * 60_000;
const phases = [
  "stopping",
  "preparing",
  "editing",
  "cancelling",
  "cancelled",
  "succeeded",
  "failed",
] as const;
export type RecoveryAction = "reset-root" | "add-key";
export type Recovery = {
  id: string;
  uid: string;
  claim: string;
  pvcUid: string;
  action: RecoveryAction;
  restart: boolean;
  started: number;
  phase: (typeof phases)[number];
  imagePullFailed?: boolean;
  jobUid?: string;
};

export function canCancelRecovery(r: Recovery) {
  return r.phase === "stopping" || r.phase === "preparing";
}

export function recoveryInProgress(r: Recovery) {
  return canCancelRecovery(r) || r.phase === "editing" || r.phase === "cancelling";
}

export function recoveryState(annotations?: Record<string, string>): Recovery | null {
  const value = annotations?.[RECOVERY];
  if (!value) return null;
  try {
    const r = JSON.parse(value) as Recovery;
    if (
      /^[0-9a-f]{32}$/.test(r.id) &&
      typeof r.uid === "string" &&
      typeof r.claim === "string" &&
      typeof r.pvcUid === "string" &&
      typeof r.restart === "boolean" &&
      (r.jobUid === undefined || typeof r.jobUid === "string") &&
      (r.imagePullFailed === undefined || typeof r.imagePullFailed === "boolean") &&
      Number.isFinite(r.started) &&
      (r.action === "reset-root" || r.action === "add-key") &&
      phases.includes(r.phase)
    )
      return r;
  } catch {
    /* Invalid metadata is never authority to edit a guest. */
  }
  return null;
}

export function recoveryActive(annotations?: Record<string, string>) {
  if (!annotations?.[RECOVERY]) return false;
  const state = recoveryState(annotations);
  return !state || recoveryInProgress(state);
}

export function assertNotRecovering(annotations?: Record<string, string>) {
  if (recoveryActive(annotations))
    throw new Error("Wait for offline recovery to finish.");
}

export function recoveryBlockReason(
  labels: Record<string, string>,
  annotations: Record<string, string>,
): string | null {
  if (labels[KMC_LABEL_RESOURCE] === KMC_RESOURCE_DEVBOX || annotations[KMC_ANN_CODEX])
    return "Offline recovery is unavailable for Dev Boxes.";
  if (labels[CAPI_LABEL_CLUSTER_NAME])
    return "Cluster API manages this VM as a cluster node. Offline recovery is unavailable for cluster nodes.";
  if (labels[KMC_LABEL_ROLE] === KMC_ROLE_ROUTER)
    return "Offline recovery is unavailable for router VMs.";
  if (labels[KMC_LABEL_RESOURCE] || labels[KMC_LABEL_ROLE])
    return "This VM has a KMC resource or role label. Offline recovery requires a standalone VM.";
  if (labels[MANAGED_BY_LABEL] !== KMC_MANAGED_BY)
    return "KMC cannot verify that it manages this VM. Offline recovery requires a standalone KMC VM.";
  return null;
}
