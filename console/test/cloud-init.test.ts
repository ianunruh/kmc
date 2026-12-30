import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { parse } from "yaml";
import { buildCloudInitDocument, buildSshUserData } from "~/vms/cloud-init";

const key = "ssh-ed25519 " + "A".repeat(68);
const launch = buildSshUserData(key, { installGuestAgent: true });

// cloud-init runs string runcmd entries in one /bin/sh script. Only the
// commands under test are on PATH, so even failures can't touch host packages.
function boot(t: TestContext, commands: Record<string, string>, doc = launch) {
  const dir = mkdtempSync(join(tmpdir(), "kmc-cloud-init-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, body] of Object.entries({ sleep: "", systemctl: "", ...commands })) {
    writeFileSync(join(dir, name), `#!/bin/sh\necho "${name} $*"\n${body}\n`, {
      mode: 0o755,
    });
  }
  const { packages, runcmd } = parse(doc);
  assert.equal(packages, undefined);
  const result = spawnSync("/bin/sh", ["-c", runcmd.join("\n")], {
    env: { PATH: dir },
    encoding: "utf8",
    timeout: 5000,
  });
  if (result.error) throw result.error;
  return { ...result, calls: result.stdout.trim().split("\n") };
}

void test("Launch VM stays inline with a 4096-bit RSA key and the platform key", () => {
  const keys = ["ssh-rsa " + "A".repeat(724) + " laptop", key + " kmc-console"];
  const doc = buildSshUserData(keys, { installGuestAgent: true });
  assert.ok(Buffer.byteLength(doc) <= 2048);
  assert.deepEqual(parse(doc).ssh_authorized_keys, keys);
  const disabled = parse(buildSshUserData(keys, { installGuestAgent: false }));
  assert.equal(disabled.packages, undefined);
  assert.equal(disabled.runcmd, undefined);
});

void test("a successful boot starts the agent immediately after installation", (t) => {
  const { calls, status, stderr } = boot(t, { "apt-get": "" });
  assert.equal(status, 0, stderr);
  assert.equal(calls.length, 3);
  assert.equal(calls[0], "apt-get update");
  assert.match(calls[1], /install qemu-guest-agent traceroute$/);
  assert.equal(calls[2], "systemctl enable --now qemu-guest-agent");
});

void test("an unreachable mirror retries both APT steps over IPv4", (t) => {
  const { calls, status, stderr } = boot(t, {
    "apt-get": 'case "$*" in *Acquire::ForceIPv4=true*) exit 0;; *) exit 100;; esac',
  });
  assert.equal(status, 0, stderr);
  assert.deepEqual(calls.slice(0, 2), ["apt-get update", "sleep 5"]);
  assert.match(calls[2], /Acquire::ForceIPv4=true .*update$/);
  assert.match(
    calls[3],
    /Acquire::ForceIPv4=true .*install qemu-guest-agent traceroute$/,
  );
  assert.equal(calls[4], "systemctl enable --now qemu-guest-agent");
});

void test("a failed install refreshes package lists on the next attempt", (t) => {
  const { calls, status, stderr } = boot(t, {
    "apt-get": 'case "$*" in *ForceIPv4*|*update) exit 0;; *) exit 100;; esac',
  });
  assert.equal(status, 0, stderr);
  assert.match(calls[1], /install qemu-guest-agent traceroute$/);
  assert.equal(calls[2], "sleep 5");
  assert.match(calls[3], /update$/);
  assert.match(calls[4], /install qemu-guest-agent traceroute$/);
  assert.equal(calls[5], "systemctl enable --now qemu-guest-agent");
});

void test("persistent failures stop cloud-init before service startup or readiness", (t) => {
  const doc = buildCloudInitDocument({
    sshPublicKeys: key,
    basePackages: true,
    readyFile: true,
  });
  const { calls, status, stderr } = boot(
    t,
    { "apt-get": "exit 100", mkdir: "", touch: "" },
    doc,
  );
  assert.equal(status, 1);
  assert.match(stderr, /package installation failed/);
  assert.equal(calls.filter((c) => c.endsWith("update")).length, 6);
  assert.deepEqual(
    calls.filter((c) => c.startsWith("sleep")),
    ["sleep 5", "sleep 15", "sleep 30", "sleep 60", "sleep 120"],
  );
  assert.equal(calls.length, 11);
});

void test("an RPM guest uses its own package manager", (t) => {
  const { calls, status, stderr } = boot(t, { dnf: "" });
  assert.equal(status, 0, stderr);
  assert.deepEqual(calls, [
    "dnf -y install qemu-guest-agent traceroute",
    "systemctl enable --now qemu-guest-agent",
  ]);
});
