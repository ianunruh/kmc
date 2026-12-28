import type { VmCondition } from "~/lib/types";

/** A stopped VM is expected to have no running VirtualMachineInstance. */
export function vmDisplayConditions(status?: {
  printableStatus?: string;
  conditions?: Partial<VmCondition>[];
}): VmCondition[] {
  const conditions: VmCondition[] = [];
  for (const c of status?.conditions ?? []) {
    const missingInstance = c.message?.trim() === "VMI does not exist";
    if (missingInstance && status?.printableStatus === "Stopped") continue;
    conditions.push({
      type: c.type ?? "Unknown",
      status: c.status ?? "Unknown",
      reason: c.reason,
      message: missingInstance ? "VM is not running" : c.message,
      lastTransitionTime: c.lastTransitionTime,
    });
  }
  return conditions;
}
