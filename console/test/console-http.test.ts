import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test, { type TestContext } from "node:test";
import { createRequestHandler, type ServerBuild } from "react-router";
import { createConsoleListener } from "~/lib/console-http.server";
import { formText } from "~/lib/form";

// Run the actual production action origin check over an HTTP connection.
async function serve(t: TestContext, publicUrl?: string) {
  const actions: string[] = [];
  const build: ServerBuild = {
    ssr: true,
    isSpaMode: false,
    prerender: [],
    future: {},
    routeDiscovery: { mode: "initial", manifestPath: "/__manifest" },
    publicPath: "/",
    assetsBuildDirectory: "",
    assets: { entry: { imports: [], module: "" }, routes: {}, url: "", version: "" },
    entry: { module: { default: () => new Response(), handleError: () => {} } },
    routes: {
      root: {
        id: "root",
        path: "/vms/:cluster/:namespace/:name",
        module: {
          default: () => null,
          async action({ request }) {
            const intent = formText(await request.formData(), "intent");
            actions.push(`${intent} ${request.url}`);
            return { ok: true };
          },
        },
      },
    },
  };
  const server = createServer(
    createConsoleListener(createRequestHandler(build, "production"), publicUrl),
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
  });
  const address = server.address();
  assert(address && typeof address !== "string");
  const local = `http://127.0.0.1:${address.port}`;
  const path = "/vms/demo/testing/atlas.data";
  const submit = (origin: string) =>
    fetch(`${local}${path}`, {
      method: "POST",
      headers: {
        Origin: origin,
        "X-Forwarded-Proto": "https",
        "X-Forwarded-Host": "other.example",
      },
      body: new URLSearchParams({ intent: "start" }),
    });
  return { local, path, actions, submit };
}

void test("HTTPS console actions behind an HTTP gateway use only the configured origin", async (t) => {
  const origin = "https://console.example:8443";
  const { actions, path, submit } = await serve(t, origin + "/");
  const accepted = await submit(origin);
  assert.equal(accepted.status, 200);
  await accepted.text();
  for (const other of ["http://console.example:8443", "https://other.example", "null"]) {
    const rejected = await submit(other);
    assert.equal(rejected.status, 400);
    assert.match(await rejected.text(), /browser origin does not match/);
  }
  assert.deepEqual(actions, [`start ${origin}${path}`]);
});

void test("without a public URL the console still accepts local HTTP actions", async (t) => {
  const { local, actions, path, submit } = await serve(t);
  const response = await submit(local);
  assert.equal(response.status, 200);
  await response.text();
  assert.deepEqual(actions, [`start ${local}${path}`]);
});
