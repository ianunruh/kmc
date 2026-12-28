import assert from "node:assert/strict";
import test from "node:test";
import { vmDisplayConditions } from "~/vms/conditions";

const missing = {
  type: "Ready",
  status: "False",
  reason: "VMINotExists",
  message: "VMI does not exist",
  lastTransitionTime: "2026-01-01T00:00:00Z",
};

void test("stopped VMs hide only the expected missing instance condition", () => {
  const warning = {
    type: "Synchronized",
    status: "False",
    reason: "DiskNotFound",
    message: "Disk missing",
    lastTransitionTime: "2026-01-01T00:01:00Z",
  };
  const conditions = vmDisplayConditions({
    printableStatus: "Stopped",
    conditions: [missing, warning],
  });
  assert.deepEqual(conditions, [warning]);
  const failure = { ...missing, reason: "FailedCreate", message: "Quota exceeded" };
  assert.deepEqual(
    vmDisplayConditions({ printableStatus: "Stopped", conditions: [failure] }),
    [failure],
  );
});

void test("a missing instance outside Stopped gets a plain language message", () => {
  const conditions = vmDisplayConditions({
    printableStatus: "Starting",
    conditions: [missing],
  });
  assert.deepEqual(conditions, [{ ...missing, message: "VM is not running" }]);
  assert.equal(missing.message, "VMI does not exist");
});
