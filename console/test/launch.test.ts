import assert from "node:assert/strict";
import test from "node:test";
import { preferredDevBoxInstanceType } from "~/devboxes/options";
import { selectVmImage, sortVmImages } from "~/images/options";
import { preferredInstanceTypeName } from "~/instancetypes/options";
import { githubPublicKeys, resolveLaunchKey } from "~/launch/launch.server";
import { fingerprintPublicKey } from "~/ssh-keys/ssh-keys.server";
import { generatePlatformConsoleKeyPair } from "~/vms/console-ssh-key.server";

function image(name: string, createdAt?: string) {
  return { namespace: "vm-images", name, createdAt };
}

void test("Launch VM defaults to the newest Ubuntu Server build across releases", () => {
  const newest = image("ubuntu-server-resolute-amd64-20261227");
  const reimported = image(
    "ubuntu-server-resolute-amd64-20260827",
    "2026-12-28T00:00:00Z",
  );
  const noble = image("ubuntu-server-noble-amd64-20261101");
  const ubuntu = image("ubuntu-24.04", "2026-12-28T00:00:00Z");
  const node = image("ubuntu-2404-kube-v1.35.7");
  const debian = image("debian", "2026-12-28T00:00:00Z");
  const fedora = image("fedora", "2026-12-29T00:00:00Z");
  const catalog = [debian, fedora, node, ubuntu, noble, reimported, newest];
  const sorted = sortVmImages(catalog);
  assert.deepEqual(sorted, [newest, noble, reimported, ubuntu, node, debian, fedora]);
  assert.equal(selectVmImage(sorted, ""), newest);
  assert.equal(catalog[0], debian);
});

void test("Launch VM falls back to PVC creation time for undated or invalid builds", () => {
  const recent = image("ubuntu-server-resolute", "2026-12-27T12:00:00Z");
  const older = image("ubuntu-server-noble", "2026-12-27T01:00:00Z");
  const invalid = image("ubuntu-server-amd64-20270230", "2026-12-26T12:00:00Z");
  const unknown = image("ubuntu-server-custom");
  const node = image("ubuntu-server-k8s-20261228");
  assert.deepEqual(sortVmImages([unknown, older, node, invalid, recent]), [
    recent,
    older,
    invalid,
    unknown,
    node,
  ]);
});

void test("Launch VM respects explicit images and never substitutes a missing selection", () => {
  const server = image("ubuntu-server-resolute-amd64-20261227");
  const chosen = image("debian");
  const images = sortVmImages([chosen, server]);
  assert.equal(selectVmImage(images, "debian"), chosen);
  assert.equal(selectVmImage(images, "vm-images/debian"), chosen);
  assert.equal(selectVmImage(images, "other/debian"), undefined);
  assert.equal(selectVmImage([], ""), undefined);
});

void test("Dev Boxes prefer u1.xlarge and fall back to the regular VM default", () => {
  const types = [{ name: "u1.medium" }, { name: "u1.2xlarge" }, { name: "u1.xlarge" }];
  assert.equal(preferredDevBoxInstanceType(types), "u1.xlarge");
  assert.equal(preferredInstanceTypeName(types), "u1.medium");
  assert.equal(preferredDevBoxInstanceType(types.slice(0, 2)), "u1.medium");
  assert.equal(preferredDevBoxInstanceType([]), undefined);
});

const account = {
  githubId: 42,
  githubLogin: "example",
  email: "example@example.test",
  teams: [],
  orgs: [],
};
const laptop = generatePlatformConsoleKeyPair();
const publicLine = laptop.publicKeyOpenSsh.split(" ").slice(0, 2).join(" ");
const fingerprint = fingerprintPublicKey(publicLine);

function selection(method: string) {
  const form = new FormData();
  form.set("sshKeyMode", method);
  return form;
}

void test("the launch picker uses only the signed-in account and rechecks the exact GitHub key", async (t) => {
  const second = generatePlatformConsoleKeyPair().publicKeyOpenSsh;
  let keys = [{ key: "invalid" }, { key: second }, { key: laptop.publicKeyOpenSsh }];
  const paths: string[] = [];
  t.mock.method(globalThis, "fetch", (url: string, options: RequestInit) => {
    const path = new URL(url).pathname;
    paths.push(path);
    assert.equal(new URL(url).origin, "https://api.github.com");
    assert.equal(new Headers(options.headers).has("Authorization"), false);
    if (path === "/users/example") return Response.json({ id: 42 });
    assert.equal(path, "/users/example/keys");
    return Response.json(keys);
  });
  const listed = await githubPublicKeys(account);
  assert.deepEqual(
    listed.map((k) => k.fingerprint),
    [fingerprintPublicKey(second), fingerprint],
  );
  const form = selection("github");
  form.set("githubLogin", "another-user");
  form.set("sshPublicKey", second);
  form.set("githubFingerprint", fingerprint);
  assert.deepEqual(await resolveLaunchKey(form, false, account), { key: publicLine });
  keys = [{ key: second }];
  assert.ok((await resolveLaunchKey(form, true, account)).error);
  assert.equal(paths.filter((p) => p.endsWith("/keys")).length, 3);
});

void test("GitHub account mismatch, API failure and missing login fail closed", async (t) => {
  const form = selection("github");
  form.set("githubFingerprint", fingerprint);
  let failed = false;
  const fetcher = t.mock.method(globalThis, "fetch", (url: string) => {
    if (failed) return new Response(null, { status: 403 });
    return Response.json(url.includes("/keys") ? [{ key: publicLine }] : { id: 7 });
  });
  assert.ok((await resolveLaunchKey(form, true)).error);
  assert.ok(
    (await resolveLaunchKey(form, true, { ...account, githubId: undefined })).error,
  );
  assert.equal(fetcher.mock.callCount(), 0);
  assert.ok((await resolveLaunchKey(form, true, account)).error);
  failed = true;
  assert.ok((await resolveLaunchKey(form, true, account)).error);
  assert.ok((await resolveLaunchKey(selection("saved"), false)).error);
});

void test("only Codex boxes may defer pairing, and uploads accept one public key", async () => {
  const form = selection("later");
  form.set("sshPublicKey", publicLine);
  assert.deepEqual(await resolveLaunchKey(form, true, account), { key: "" });
  assert.ok((await resolveLaunchKey(form, false, account)).error);
  form.set("sshKeyMode", "paste");
  assert.deepEqual(await resolveLaunchKey(form, false), { key: publicLine });
  for (const invalid of [
    "",
    laptop.privateKeyPem,
    publicLine + "\n" + publicLine,
    "ssh-ed25519 AAAA",
  ]) {
    form.set("sshPublicKey", invalid);
    assert.ok((await resolveLaunchKey(form, true)).error);
  }
});
