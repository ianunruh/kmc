import assert from "node:assert/strict";
import test from "node:test";
import { preferredDevBoxInstanceType } from "~/devboxes/options";
import { preferredInstanceTypeName } from "~/instancetypes/options";
import { githubPublicKeys, resolveLaunchKey } from "~/launch/launch.server";
import { fingerprintPublicKey } from "~/ssh-keys/ssh-keys.server";
import { generatePlatformConsoleKeyPair } from "~/vms/console-ssh-key.server";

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
