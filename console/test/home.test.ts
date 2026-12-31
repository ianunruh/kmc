import assert from "node:assert/strict";
import test from "node:test";
import { MantineProvider } from "@mantine/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterContextProvider, RouterProvider } from "react-router";
import Home, { loader } from "~/routes/home";

function renderHome(user: { githubLogin: string; name: string } | null) {
  const router = createMemoryRouter(
    [{ id: "root", path: "/", children: [{ index: true, Component: Home }] }],
    { hydrationData: { loaderData: { root: { user } } } },
  );
  return renderToStaticMarkup(
    createElement(MantineProvider, null, createElement(RouterProvider, { router })),
  );
}

void test("home greets the user by login and links to the three views and both forms", () => {
  const html = renderHome({ githubLogin: "fox", name: "Alex Fox" });
  assert.match(html, /Welcome back, fox/);
  assert.doesNotMatch(html, /Alex Fox/);
  assert.match(renderHome(null), /Welcome back<\/h1>/);
  assert.match(html, /Network latency/);
  assert.match(html, /href="\/fleet\?view=backbone"/);
  assert.match(html, /aria-busy="true"/);
  for (const path of [
    "/vms",
    "/dev-boxes",
    "/apps",
    "/vms/create",
    "/dev-boxes/create",
  ]) {
    assert.ok(html.includes(`href="${path}"`), path);
  }
});

void test("old filtered home bookmarks open the VM list with their query intact", () => {
  function load(search: string) {
    const url = new URL("https://console.example/" + search);
    return loader({
      url,
      request: new Request(url),
      params: {},
      pattern: "/",
      context: new RouterContextProvider(),
    });
  }

  assert.equal(load(""), null);
  assert.equal(load("?source=bookmark"), null);
  const query = "?cluster=west&q=a%26b&owner=fox";
  assert.equal(load(query)?.headers.get("Location"), "/vms" + query);
});
