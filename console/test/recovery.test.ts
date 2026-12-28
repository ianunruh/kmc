import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { V1Job, V1Secret } from "@kubernetes/client-node";
import { authMiddleware } from "~/lib/auth/middleware.server";
import { createSessionCookie } from "~/lib/auth/session.server";
import { ed25519PublicKeyToOpenSsh } from "~/vms/console-ssh-key.server";
import {
  FENCE,
  RECOVERY,
  assertNotRecovering,
  canCancelRecovery,
  recoveryActive,
  recoveryBlockReason,
  recoveryState,
  type Recovery,
} from "~/vms/recovery";
import { recoverRequest } from "~/vms/recovery-action.server";
import { generateRootPassword, recoveryJob } from "~/vms/recovery-job.server";
import { rootClaim } from "~/vms/recovery.server";

const target = { cluster: "recovery-test", namespace: "tenant", name: "example" };
const uid = "233b3868-2122-4530-9818-b0bf395a048d";
const pvcUid = "dc864d60-3e85-41bf-9db3-e8128a1d402e";
const labels = { "app.kubernetes.io/managed-by": "kmc", "kubevirt.io/vm": target.name };
const origin = "https://kmc.example.org";

function machine(running = true) {
  return {
    metadata: {
      uid,
      name: target.name,
      resourceVersion: "9",
      labels,
      annotations: {} as Record<string, string>,
    },
    spec: {
      runStrategy: running ? "Always" : "Halted",
      template: {
        spec: {
          nodeSelector: {} as Record<string, string>,
          volumes: [
            { name: "other", dataVolume: { name: "extra" } },
            { name: "root", dataVolume: { name: "disk" } },
          ],
        },
      },
    },
    status: { printableStatus: running ? "Running" : "Stopped" },
  };
}

void test("only the dedicated root DataVolume of the selected standalone VM is eligible", () => {
  const vm = machine();
  assert.equal(rootClaim(vm, uid), "disk");
  assert.throws(() => rootClaim(vm, "recreated"), /changed/);
  assert.equal(recoveryBlockReason(labels, {}), null);
  for (const [blockedLabels, annotations, reason] of [
    [{}, {}, /cannot verify/],
    [{ ...labels, "kmc.ianunruh.com/role": "router" }, {}, /router/],
    [{ ...labels, "kmc.ianunruh.com/resource": "devbox" }, {}, /Dev Boxes/],
    [{ ...labels, "kmc.ianunruh.com/role": "other" }, {}, /standalone/],
    [{ ...labels, "cluster.x-k8s.io/cluster-name": "node" }, {}, /cluster node/],
    [labels, { "kmc.ianunruh.com/codex-network": "personal" }, /Dev Boxes/],
  ] as const) {
    assert.match(recoveryBlockReason(blockedLabels, annotations) ?? "", reason);
    assert.throws(
      () =>
        rootClaim(
          { ...vm, metadata: { ...vm.metadata, labels: blockedLabels, annotations } },
          uid,
        ),
      /standalone/,
    );
  }
  vm.spec.template.spec.volumes.pop();
  assert.throws(() => rootClaim(vm, uid), /standalone/);
  assert.throws(() => assertNotRecovering({ [RECOVERY]: "bad state" }), /recovery/);
});

void test("random passwords match the hash installed in shadow and are never reused", async () => {
  const a = await generateRootPassword(),
    b = await generateRootPassword();
  assert.match(a.password, /^[A-Za-z0-9_-]{32}$/);
  assert.notEqual(a.password, b.password);
  assert.notEqual(a.credential, b.credential);
  const salt = a.credential.split("$")[2];
  const hash = execFileSync("openssl", ["passwd", "-6", "-salt", salt, "-stdin"], {
    input: a.password + "\n",
    encoding: "utf8",
  });
  assert.equal(hash.trim(), a.credential);
});

// A local Kubernetes API double exercises the real auth middleware, route
// boundary, impersonating transport, CAS, and detached job monitor together.
async function fixture(t: TestContext, running = true) {
  const dir = mkdtempSync(join(tmpdir(), "kmc-recovery-"));
  const config = join(dir, "clusters.yaml");
  const vm = machine(running);
  const changes: string[] = [];
  const writes: string[] = [];
  const requests: string[] = [];
  const opts = {
    allowed: true,
    shared: false,
    outcome: "Complete",
    stale: false,
    busy: false,
    pending: false,
    holdDeletion: false,
    denyDeletion: false,
    conflictOnCancel: false,
  };
  let job: V1Job | undefined;
  let secret: V1Secret | undefined;
  let complete!: () => void;
  const finished = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const keyPath = join(dir, "server.key");
  const cert = execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      keyPath,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const server = createServer({ key: readFileSync(keyPath), cert }, async (req, res) => {
    const path = req.url!;
    requests.push(path);
    assert.equal(req.headers["impersonate-user"], "oidc:ian@example.org");
    let body = "";
    for await (const bytes of req) body += bytes;
    if (body) writes.push(body);
    const send = (data: unknown, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    const dry = path.endsWith("?dryRun=All");
    if (path.endsWith("selfsubjectaccessreviews")) {
      assert.deepEqual(JSON.parse(body).spec.resourceAttributes, {
        verb: "recover",
        resource: "virtualmachines",
        group: "kubevirt.io",
        name: target.name,
        namespace: target.namespace,
      });
      return send({ status: { allowed: opts.allowed } });
    }
    if (path.endsWith("/virtualmachines/example")) {
      if (req.method === "PATCH") {
        const patch = JSON.parse(body);
        if (
          opts.conflictOnCancel &&
          recoveryState(patch.metadata.annotations)?.phase === "cancelling"
        ) {
          const r = recoveryState(vm.metadata.annotations)!;
          vm.metadata.annotations[RECOVERY] = JSON.stringify({ ...r, phase: "editing" });
          vm.metadata.resourceVersion = String(Number(vm.metadata.resourceVersion) + 1);
        }
        if (opts.stale || patch.metadata.resourceVersion !== vm.metadata.resourceVersion)
          return send({}, 409);
        assert.equal(patch.metadata.uid, uid);
        assert.equal(patch.metadata.resourceVersion, vm.metadata.resourceVersion);
        vm.metadata.resourceVersion = String(Number(vm.metadata.resourceVersion) + 1);
        vm.metadata.annotations = patch.metadata.annotations;
        vm.spec.runStrategy = patch.spec.runStrategy;
        vm.spec.template.spec.nodeSelector = patch.spec.template.spec.nodeSelector;
        changes.push(recoveryState(vm.metadata.annotations)!.phase);
      }
      return send(vm);
    }
    if (path.endsWith("/virtualmachines"))
      return send({
        items: opts.shared ? [vm, { ...vm, metadata: { uid: "other" } }] : [vm],
      });
    if (path.endsWith("/virtualmachineinstances/example")) return send({}, 404);
    if (path.endsWith("/pods") || path.includes("/pods?labelSelector=")) {
      const items: unknown[] = [];
      if (opts.busy)
        items.push({
          spec: { volumes: [{ persistentVolumeClaim: { claimName: "disk" } }] },
        });
      if (job && !job.status?.conditions?.length) {
        items.push({
          metadata: { ownerReferences: [{ kind: "Job", uid: "job-uid" }] },
          spec: job.spec!.template.spec,
          status: {
            phase: opts.pending ? "Pending" : "Running",
            containerStatuses: [
              {
                name: "recovery",
                state: opts.pending
                  ? { waiting: { reason: "ImagePullBackOff" } }
                  : { running: {} },
              },
            ],
          },
        });
      }
      return send({ items });
    }
    if (path.endsWith("/datavolumes/disk"))
      return send({ metadata: { labels }, status: { phase: "Succeeded" } });
    if (path.endsWith("/persistentvolumeclaims/disk"))
      return send({
        metadata: { uid: pvcUid },
        spec: {
          accessModes: ["ReadWriteOnce"],
          volumeMode: running ? "Block" : "Filesystem",
        },
        status: { phase: "Bound" },
      });
    if (path.includes("/jobs/")) {
      if (req.method === "DELETE") {
        assert.equal(JSON.parse(body).preconditions.uid, "job-uid");
        if (opts.denyDeletion) return send({}, 403);
        if (recoveryState(vm.metadata.annotations)?.phase === "cancelling") {
          assert.equal(JSON.parse(body).propagationPolicy, "Foreground");
          if (opts.holdDeletion) job!.metadata!.deletionTimestamp = new Date();
          else job = undefined;
        }
        changes.push("cleanup");
        complete();
      }
      return job ? send(job) : send({}, 404);
    }
    if (path.includes("/jobs")) {
      if (dry) return send({});
      assert.equal(vm.spec.runStrategy, "Halted");
      assert.equal(
        vm.spec.template.spec.nodeSelector[FENCE],
        recoveryState(vm.metadata.annotations)?.id,
      );
      assert.throws(() => assertNotRecovering(vm.metadata.annotations));
      job = JSON.parse(body) as V1Job;
      job.metadata!.uid = "job-uid";
      changes.push("job");
      return send(job);
    }
    if (path.includes("/secrets")) {
      if (!dry) {
        assert.equal(recoveryState(vm.metadata.annotations)?.phase, "editing");
        secret = JSON.parse(body) as V1Secret;
        job!.status = { conditions: [{ type: opts.outcome, status: "True" }] };
        changes.push("input");
      }
      return send({});
    }
    return send({}, 500);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  writeFileSync(
    config,
    JSON.stringify({
      clusters: [
        {
          id: target.cluster,
          apiServer: "https://127.0.0.1:" + address.port,
          caData: cert.toString("base64"),
          token: "dummy",
        },
      ],
    }),
  );
  const env = process.env;
  process.env = {
    ...env,
    KMC_CLUSTERS_CONFIG: config,
    KMC_SESSION_SECRET: "x".repeat(48),
    KMC_AUTH_MODE: "impersonate",
    KMC_GITHUB_ORGS: "",
    KMC_PUBLIC_URL: origin,
    KMC_CONSOLE_SSH_USER: "ubuntu",
  };
  t.after(() => {
    server.close();
    process.env = env;
    rmSync(dir, { recursive: true, force: true });
  });
  const cookie = (
    await createSessionCookie({
      githubId: 1,
      githubLogin: "ian",
      email: "ian@example.org",
      teams: [{ org: "example", slug: "ops" }],
      orgs: [],
    })
  ).split(";")[0];
  async function submit(fields: Record<string, string> = {}, source = origin) {
    const request = new Request(origin + "/vms/recovery", {
      method: "POST",
      headers: { cookie, origin: source },
      body: new URLSearchParams({ intent: "reset-root", uid, ...fields }),
    });
    const response = await authMiddleware({ request }, async () => {
      const result = await recoverRequest(request, target);
      return Response.json(result.data, result.init ?? undefined);
    });
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    return (await response.json()) as { error?: string; password?: string; id?: string };
  }
  return {
    restore(phase: Recovery["phase"]) {
      const r: Recovery = {
        id: "2".repeat(32),
        uid,
        claim: "disk",
        pvcUid,
        action: "add-key",
        restart: true,
        started: Date.now(),
        phase,
      };
      vm.spec.runStrategy = "Halted";
      vm.spec.template.spec.nodeSelector[FENCE] = r.id;
      vm.metadata.annotations[RECOVERY] = JSON.stringify(r);
      if (phase !== "stopping") {
        job = recoveryJob(target.name, r, false, "ubuntu", "test");
        job.metadata!.uid = "job-uid";
      }
      return r;
    },
    releaseJob() {
      job = undefined;
    },
    submit,
    changes,
    writes,
    requests,
    opts,
    vm,
    finished,
    get job() {
      return job!;
    },
    get input() {
      return secret!;
    },
  };
}

void test("reject supplied passwords, stale targets, cross-origin requests, shared disks and missing authorization before stopping", async (t) => {
  const f = await fixture(t);
  for (const field of ["password", "rootPassword", "hash", "credential", "claim"]) {
    assert.match((await f.submit({ [field]: "weak" })).error!, /Invalid/);
  }
  assert.match((await f.submit({}, "https://other.invalid")).error!, /Sign in/);
  assert.equal(f.requests.length, 0);
  f.opts.allowed = false;
  assert.match((await f.submit()).error!, /permission/);
  f.opts.allowed = true;
  assert.match((await f.submit({ uid: "recreated" })).error!, /changed/);
  f.opts.shared = true;
  assert.match((await f.submit()).error!, /exclusive/);
  f.opts.shared = false;
  f.opts.stale = true;
  assert.match((await f.submit()).error!, /changed/);
  assert.deepEqual(f.changes, []);
});

void test(
  "reset sends only a hash to the cluster, guards the block disk and restarts on success",
  { timeout: 12000 },
  async (t) => {
    const f = await fixture(t);
    const response = await f.submit();
    assert.ifError(response.error);
    assert.ok(response.password);
    await f.finished;
    assert.deepEqual(f.changes, [
      "stopping",
      "preparing",
      "job",
      "editing",
      "input",
      "succeeded",
      "cleanup",
    ]);
    assert.equal(f.vm.spec.runStrategy, "Always");
    assert.equal(f.vm.spec.template.spec.nodeSelector[FENCE], null);
    assert.equal(recoveryState(f.vm.metadata.annotations)?.id, response.id);
    assert.ok(f.writes.every((body) => !body.includes(response.password!)));
    assert.match(f.input.stringData!.credential, /^\$6\$/);
    assert.ok(f.input.immutable);
    assert.equal(f.input.metadata?.ownerReferences?.[0].uid, "job-uid");
    const pod = f.job.spec!.template.spec!;
    assert.equal(pod.automountServiceAccountToken, false);
    assert.equal(pod.volumes?.find((v) => v.name === "input")?.secret?.optional, true);
    assert.match(pod.containers[0].command?.join(" ") ?? "", /until .*input\/credential/);
    assert.deepEqual(pod.containers[0].volumeDevices, [
      { name: "root", devicePath: "/dev/kmc-root" },
    ]);
    assert.equal(pod.volumes?.[0].persistentVolumeClaim?.claimName, "disk");
  },
);

void test(
  "add a validated public key to the configured login, preserving stopped state",
  { timeout: 12000 },
  async (t) => {
    const f = await fixture(t, false);
    const key = ed25519PublicKeyToOpenSsh(generateKeyPairSync("ed25519").publicKey);
    const form = { intent: "add-key", sshKeyMode: "paste", sshPublicKey: key };
    assert.match(
      (await f.submit({ ...form, sshPublicKey: key + "\n" + key })).error!,
      /valid/,
    );
    assert.deepEqual(f.changes, []);
    const response = await f.submit(form);
    assert.ifError(response.error);
    assert.equal(response.password, undefined);
    await f.finished;
    assert.equal(f.input.stringData!.credential, key.split(" ").slice(0, 2).join(" "));
    assert.equal(f.vm.spec.runStrategy, "Halted");
    const container = f.job.spec!.template.spec!.containers[0];
    assert.deepEqual(container.args, [
      "add-key",
      "ubuntu",
      createHash("sha256").update(f.input.stringData!.credential).digest("hex"),
    ]);
    assert.ok(container.volumeMounts?.some((m) => m.mountPath === "/disk"));
    assert.equal(container.volumeDevices, undefined);
  },
);

void test("a failed recovery never restarts the VM", { timeout: 12000 }, async (t) => {
  const f = await fixture(t);
  f.opts.outcome = "Failed";
  assert.ifError((await f.submit()).error);
  await f.finished;
  assert.equal(f.vm.spec.runStrategy, "Halted");
  assert.equal(recoveryState(f.vm.metadata.annotations)?.phase, "failed");
});

void test("a stopped VM with an active disk consumer is never edited", async (t) => {
  const f = await fixture(t, false);
  f.opts.busy = true;
  assert.match((await f.submit()).error!, /in use/);
  assert.deepEqual(f.changes, []);
});

void test(
  "cancel an image pull, withhold input and wait for both Job and disk release",
  { timeout: 12000 },
  async (t) => {
    const f = await fixture(t, false);
    f.opts.pending = true;
    f.opts.holdDeletion = true;
    const start = await f.submit();
    assert.ifError(start.error);
    const state = () => recoveryState(f.vm.metadata.annotations)!;
    while (!state().imagePullFailed) await delay(10);
    assert.ok(canCancelRecovery(state()));
    assert.equal(state().phase, "preparing");
    assert.equal(f.input, undefined);
    const response = await f.submit({ intent: "cancel", id: start.id! });
    assert.ifError(response.error);
    assert.equal(response.password, undefined);
    assert.equal(state().phase, "cancelling");
    assert.equal(recoveryActive(f.vm.metadata.annotations), true);
    assert.equal(f.vm.spec.template.spec.nodeSelector[FENCE], start.id);
    assert.equal(f.job.metadata?.deletionTimestamp instanceof Date, true);
    f.opts.busy = true;
    f.releaseJob();
    // Let the original worker observe cancellation while a consumer still holds the disk.
    await delay(3300);
    assert.equal(state().phase, "cancelling");
    assert.equal(f.vm.spec.template.spec.nodeSelector[FENCE], start.id);
    f.opts.busy = false;
    while (state().phase !== "cancelled") await delay(20);
    assert.equal(recoveryActive(f.vm.metadata.annotations), false);
    assert.equal(f.vm.spec.template.spec.nodeSelector[FENCE], null);
    assert.equal(f.vm.spec.runStrategy, "Halted");
    assert.equal(f.input, undefined);
    assert.deepEqual(f.changes, [
      "stopping",
      "preparing",
      "job",
      "preparing",
      "cancelling",
      "cleanup",
      "cancelled",
    ]);
  },
);

void test("cancellation before startup keeps a formerly running VM halted", async (t) => {
  const f = await fixture(t);
  const r = f.restore("stopping");
  assert.ifError((await f.submit({ intent: "cancel", id: r.id })).error);
  assert.deepEqual(f.changes, ["cancelling", "cancelled"]);
  assert.equal(f.vm.spec.runStrategy, "Halted");
  assert.equal(f.vm.spec.template.spec.nodeSelector[FENCE], null);
  assert.equal(f.job, undefined);
  assert.equal(f.input, undefined);
});

void test("cancel requires current authorization, identity, exclusive disk and matching Job", async (t) => {
  const f = await fixture(t, false);
  const r = f.restore("preparing");
  const cancel = { intent: "cancel", id: r.id };
  assert.match((await f.submit({ ...cancel, claim: "other" })).error!, /Invalid/);
  assert.match((await f.submit(cancel, "https://other.invalid")).error!, /Sign in/);
  f.opts.allowed = false;
  assert.match((await f.submit(cancel)).error!, /permission/);
  f.opts.allowed = true;
  assert.match((await f.submit({ ...cancel, id: "a".repeat(32) })).error!, /changed/);
  assert.match((await f.submit({ ...cancel, uid: "recreated" })).error!, /changed/);
  f.opts.shared = true;
  assert.match((await f.submit(cancel)).error!, /exclusive/);
  f.opts.shared = false;
  f.job.metadata!.labels![FENCE] = "different";
  assert.match((await f.submit(cancel)).error!, /changed/);
  f.releaseJob();
  assert.match((await f.submit(cancel)).error!, /starting/);
  assert.deepEqual(f.changes, []);
});

void test("an edit winning the version race cannot be cancelled or unfenced", async (t) => {
  const f = await fixture(t, false);
  const r = f.restore("preparing");
  f.opts.conflictOnCancel = true;
  const cancel = { intent: "cancel", id: r.id };
  assert.match((await f.submit(cancel)).error!, /changed/);
  assert.match((await f.submit(cancel)).error!, /no longer/);
  assert.equal(canCancelRecovery(recoveryState(f.vm.metadata.annotations)!), false);
  assert.deepEqual(f.changes, []);
  assert.equal(f.vm.spec.template.spec.nodeSelector[FENCE], r.id);
});

void test("failed cleanup stays fenced and cancellation can resume after a console restart", async (t) => {
  const f = await fixture(t, false);
  const r = f.restore("preparing");
  f.opts.denyDeletion = true;
  const cancel = { intent: "cancel", id: r.id };
  assert.match((await f.submit(cancel)).error!, /permission/);
  assert.equal(f.vm.spec.template.spec.nodeSelector[FENCE], r.id);
  assert.deepEqual(f.changes, ["cancelling"]);
  f.job.metadata!.uid = "replacement-job";
  assert.match((await f.submit(cancel)).error!, /changed/);
  assert.deepEqual(f.changes, ["cancelling"]);
  f.releaseJob();
  assert.ifError((await f.submit(cancel)).error);
  assert.deepEqual(f.changes, ["cancelling", "cancelled"]);
  assert.equal(f.vm.spec.runStrategy, "Halted");
});

void test("interrupted recovery only releases a matching, idle disk and treats an unknown result as failure", async (t) => {
  const f = await fixture(t, false);
  const id = "1".repeat(32);
  f.vm.spec.template.spec.nodeSelector[FENCE] = id;
  f.vm.metadata.annotations[RECOVERY] = JSON.stringify({
    id,
    uid,
    claim: "disk",
    pvcUid,
    action: "reset-root",
    restart: true,
    started: Date.now() - 13 * 60_000,
    phase: "editing",
  });
  assert.match((await f.submit()).error!, /already active/);
  assert.match((await f.submit({ intent: "finish", id: "other" })).error!, /changed/);
  f.opts.busy = true;
  assert.match((await f.submit({ intent: "finish", id })).error!, /in use/);
  assert.deepEqual(f.changes, []);
  f.opts.busy = false;
  assert.ifError((await f.submit({ intent: "finish", id })).error);
  assert.deepEqual(f.changes, ["failed"]);
  assert.equal(f.vm.spec.runStrategy, "Halted");
  assert.equal(f.vm.spec.template.spec.nodeSelector[FENCE], null);
});
