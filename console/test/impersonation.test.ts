import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createSecureServer } from "node:http2";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runWithActor } from "~/lib/auth/actor.server";
import { getClusterClients } from "~/lib/k8s/clients.server";

void test("VM lists send separate impersonation groups to an HTTP/2-capable API server", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kmc-impersonation-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const keyPath = join(dir, "key.pem");
  const cert = execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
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
  const server = createSecureServer({
    key: readFileSync(keyPath),
    cert,
    allowHTTP1: true,
  });
  let received: string[] = [];
  server.on("request", (req, res) => {
    // The normalized headers object also joins duplicates. Inspect the wire values.
    received = req.rawHeaders.filter(
      (_, i, headers) =>
        i % 2 === 1 && headers[i - 1].toLowerCase() === "impersonate-group",
    );
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ items: [] }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
  });
  const address = server.address();
  assert(address && typeof address !== "string");

  const config = join(dir, "clusters.yaml");
  writeFileSync(
    config,
    JSON.stringify({
      clusters: [
        {
          id: "test",
          apiServer: `https://127.0.0.1:${address.port}`,
          caData: cert.toString("base64"),
          token: "test-token",
        },
      ],
    }),
  );
  const env = process.env;
  process.env = { ...env, KMC_AUTH_MODE: "impersonate", KMC_CLUSTERS_CONFIG: config };
  t.after(() => {
    process.env = env;
  });
  const actor = {
    user: "oidc:user@example.com",
    groups: ["system:authenticated", "oidc:example:operators", "oidc:example:readers"],
  };
  await runWithActor(actor, () =>
    getClusterClients("test").custom.listClusterCustomObject({
      group: "kubevirt.io",
      version: "v1",
      plural: "virtualmachines",
    }),
  );
  assert.deepEqual(received, actor.groups);
});
