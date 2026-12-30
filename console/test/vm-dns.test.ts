import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { IpAddressCr, VmDnsBindingCr } from "~/lib/k8s/networking-cr.server";
import {
  changeVmDns,
  dnsHostname,
  dnsTargets,
  loadVmDns,
  loadVmDnsConnections,
} from "~/vms/dns.server";

const vm = { cluster: "test", namespace: "dev", name: "web", uid: "vm-1", labels: {} };
const floating = {
  metadata: { name: "float", uid: "fip-1", namespace: "dev", generation: 1 },
  spec: { vpcRef: { name: "lan" }, privateAddress: "10.0.0.2" },
  status: { phase: "Associated", address: "192.0.2.1", observedGeneration: 1 },
};
function claim(address: string, kind: string, name: string, uid: string): IpAddressCr {
  return {
    metadata: {
      name: address.replaceAll(".", "-"),
      namespace: "dev",
      generation: 1,
      ownerReferences: [{ apiVersion: "v1", kind, name, uid, controller: true }],
    },
    spec: { address, poolRef: { kind: "VPC", name: "lan" }, claimRef: { kind, name } },
    status: { phase: "Bound", observedGeneration: 1 },
  };
}
const guest = claim("10.0.0.2", "VirtualMachine", vm.name, vm.uid);
const publicIp = claim("192.0.2.1", "FloatingIP", "float", "fip-1");

void test("hostname validation checks label lengths, zone boundaries and case", () => {
  const zones = ["example.com", "example.org"];
  assert.equal(dnsHostname("  Web.Dev.Example.ORG. ", zones), "web.dev.example.org");
  for (const name of [
    "example.com",
    "web.notexample.com",
    "web.example.com.evil",
    "*.example.com",
    "a..example.org",
    "a-.example.org",
    "https://web.example.com",
    "abc:22",
    "192.0.2.1",
    "a".repeat(64) + ".example.org",
    "a.".repeat(125) + "example.org",
  ]) {
    assert.throws(() => dnsHostname(name, zones), name);
  }
});

void test("only current guest claims and matching floating IP associations are eligible", () => {
  const ips = [guest, publicIp, claim("10.0.0.8", "VirtualMachine", vm.name, "old-vm")];
  assert.deepEqual(
    dnsTargets(vm, ips, [floating]).map((target) => target.ref),
    [
      { kind: "IPAddress", name: "10-0-0-2" },
      { kind: "FloatingIP", name: "float" },
    ],
  );
  assert.equal(dnsTargets(vm, [guest], [floating]).length, 1);
  assert.equal(dnsTargets(vm, [publicIp], [floating]).length, 0);
  assert.equal(dnsTargets({ ...vm, namespace: "other" }, ips, [floating]).length, 0);
  assert.equal(
    dnsTargets(
      vm,
      [{ ...guest, status: { phase: "Bound", observedGeneration: 0 } }, publicIp],
      [floating],
    ).length,
    0,
  );
  for (const spec of [
    { targetVM: { name: "other" } },
    { vpcRef: { name: "other" } },
    { privateAddress: "" },
  ]) {
    assert.equal(
      dnsTargets(vm, ips, [{ ...floating, spec: { ...floating.spec, ...spec } }]).length,
      1,
    );
  }
});

async function mockKubernetes(t: TestContext, handler: RequestListener) {
  const dir = mkdtempSync(join(tmpdir(), "kmc-vm-dns-"));
  const config = join(dir, "kubeconfig");
  const env = process.env;
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    process.env = env;
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const addr = server.address();
  assert(addr && typeof addr !== "string");
  writeFileSync(
    config,
    JSON.stringify({
      clusters: [
        {
          name: "test",
          cluster: {
            "insecure-skip-tls-verify": true,
            server: `http://127.0.0.1:${addr.port}`,
          },
        },
      ],
      contexts: [{ name: "test", context: { cluster: "test", user: "test" } }],
      users: [{ name: "test", user: {} }],
      "current-context": "test",
    }),
  );
  process.env = {
    ...env,
    KUBECONFIG: config,
    KMC_AUTH_MODE: "kubeconfig",
    KMC_AUTH_PROVIDER: "github",
  };
}

void test("Connection Details reads current VM names without needing the target picker", async (t) => {
  const paths: string[] = [];
  const vmRef = { namespace: vm.namespace, name: vm.name, uid: vm.uid };
  const status = {
    phase: "Observed",
    address: "192.0.2.1",
    observedGeneration: 1,
    message: "Internal controller details",
  };
  const active = {
    metadata: { name: "web.example.com", uid: "a", generation: 1 },
    spec: { vmRef, targetRef: { kind: "FloatingIP", name: "float" } },
    status,
  };
  const alias = {
    metadata: { name: "alt.example.com", uid: "b", generation: 2 },
    spec: { vmRef, targetRef: { kind: "IPAddress", name: "10-0-0-2" } },
    status,
  };
  const deleting = {
    ...active,
    metadata: { ...active.metadata, deletionTimestamp: "2026-01-01T00:00:00Z" },
  };
  let forbidden = false;
  await mockKubernetes(t, (req, res) => {
    const path = req.url?.split("?")[0] ?? "";
    paths.push(path);
    res.setHeader("content-type", "application/json");
    if (path.endsWith("/kmc-vm-dns"))
      return res.end(JSON.stringify({ data: { zones: "example.com" } }));
    if (forbidden) {
      res.statusCode = 403;
      return res.end(JSON.stringify({ code: 403 }));
    }
    res.end(JSON.stringify({ items: [active, alias, deleting] }));
  });
  assert.deepEqual(await loadVmDnsConnections(vm), {
    vmUid: vm.uid,
    bindings: [
      {
        hostname: "web.example.com",
        uid: "a",
        target: active.spec.targetRef,
        address: status.address,
        status: "Configured",
        configured: true,
      },
      {
        hostname: "alt.example.com",
        uid: "b",
        target: alias.spec.targetRef,
        address: undefined,
        status: "Pending",
        configured: false,
      },
    ],
  });
  assert.deepEqual(paths, [
    "/api/v1/namespaces/kmc-system/configmaps/kmc-vm-dns",
    "/apis/kmc.ianunruh.com/v1alpha1/vmdnsbindings",
  ]);
  for (const [phase, label] of [
    ["Pending", "Waiting for IP"],
    ["Submitted", "Publishing"],
    ["Conflict", "Name in use"],
    ["Error", "Update failed"],
  ]) {
    status.phase = phase;
    const binding = (await loadVmDnsConnections(vm))?.bindings[0];
    assert.equal(binding?.status, label);
    assert.equal(binding.configured, false);
  }
  active.metadata.name = "web.example.org";
  assert.equal(
    (await loadVmDnsConnections(vm))?.bindings[0].status,
    "Unsupported domain",
  );
  assert.deepEqual(
    (await loadVmDnsConnections({ ...vm, uid: "replacement" }))?.bindings,
    [],
  );
  assert.equal(await loadVmDnsConnections({ ...vm, uid: undefined }), null);
  forbidden = true;
  assert.equal(await loadVmDnsConnections(vm), null);
});

void test("VM DNS creates, retargets and deletes only this VM's binding using the Kubernetes API", async (t) => {
  const names = "/apis/kmc.ianunruh.com/v1alpha1/vmdnsbindings";
  let binding: VmDnsBindingCr | undefined;
  let deletion: unknown;
  await mockKubernetes(t, async (req, res) => {
    const path = req.url?.split("?")[0];
    let body = "";
    req.setEncoding("utf8");
    for await (const chunk of req) body += chunk;
    function send(value: unknown, code = 200) {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    }
    if (path === "/api/v1/namespaces/kmc-system/configmaps/kmc-vm-dns")
      return send({ data: { zones: "example.com" } });
    if (path?.endsWith("/dev/ipaddresses")) return send({ items: [guest, publicIp] });
    if (path?.endsWith("/dev/floatingips")) return send({ items: [floating] });
    if (path === names && req.method === "GET")
      return send({ items: binding ? [binding] : [] });
    if (path === names && req.method === "POST") {
      if (binding) return send({ code: 409, message: "Already exists" }, 409);
      const created = JSON.parse(body) as VmDnsBindingCr;
      binding = {
        ...created,
        metadata: { ...created.metadata, uid: "binding-1", resourceVersion: "1" },
      };
      return send(binding, 201);
    }
    if (path === names + "/web.example.com" && binding) {
      if (req.method === "PUT") binding = JSON.parse(body) as VmDnsBindingCr;
      if (req.method === "DELETE") deletion = JSON.parse(body);
      return send(binding);
    }
    send({ code: 404 }, 404);
  });
  const form = new FormData();
  form.set("vmUid", vm.uid);
  form.set("hostname", "Web.Example.com.");
  form.set("target", "IPAddress/10-0-0-2/192.0.2.9");
  await assert.rejects(changeVmDns(vm, "bind-dns", form), /currently allocated/);
  const initial = await loadVmDns(vm);
  assert(initial?.targets);
  form.set("target", initial.targets[0].value);
  await changeVmDns(vm, "bind-dns", form);
  assert.deepEqual(binding?.spec.vmRef, { namespace: "dev", name: "web", uid: "vm-1" });
  assert.equal(binding?.metadata.name, "web.example.com");
  assert.deepEqual(binding?.spec.targetRef, initial.targets[0].ref);
  await assert.rejects(changeVmDns(vm, "bind-dns", form), /already has a VM binding/);
  form.set("bindingUid", "binding-1");
  form.set("target", initial.targets[1].value);
  await changeVmDns(vm, "change-dns", form);
  assert.deepEqual(binding?.spec.targetRef, initial.targets[1].ref);
  assert.equal(binding?.metadata.resourceVersion, "1");
  assert.equal((await loadVmDns({ ...vm, uid: "other" }))?.bindings?.length, 0);
  await assert.rejects(
    changeVmDns({ ...vm, name: "other" }, "remove-dns", form),
    /another VM/,
  );
  form.set("bindingUid", "old");
  await assert.rejects(changeVmDns(vm, "remove-dns", form), /binding changed/);
  assert.equal(deletion, undefined);
  form.set("bindingUid", "binding-1");
  await changeVmDns(vm, "remove-dns", form);
  assert.deepEqual(deletion, { preconditions: { uid: "binding-1" } });
});
