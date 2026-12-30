import assert from "node:assert/strict";
import test from "node:test";
import { MantineProvider } from "@mantine/core";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import {
  databasesListPath,
  imagesListPath,
  kubeClustersListPath,
  transitGatewaysListPath,
  vmsListPath,
} from "~/lib/format";
import { TimeZoneProvider } from "~/lib/time-zone";
import { PageHeader, PageHeaderFact } from "~/ui/page-header";
import { ResourceFacts } from "~/ui/resource-facts";
import { ResourceStatus } from "~/ui/resource-link";

const resource = { cluster: "west", age: "2026-07-05T00:00:00Z" };

function renderHeader(
  props: ComponentProps<typeof ResourceFacts> & ComponentProps<typeof ResourceStatus>,
) {
  const header = createElement(PageHeader, {
    title: "atlas",
    status: createElement(ResourceStatus, props),
    facts: createElement(ResourceFacts, props),
  });
  const clock = {
    initialTimeZone: "UTC",
    initialNow: Date.parse(resource.age) + 2 * 86400000,
    children: header,
  };
  return renderToStaticMarkup(
    createElement(
      MantineProvider,
      null,
      createElement(MemoryRouter, null, createElement(TimeZoneProvider, clock)),
    ),
  );
}

void test("cluster status and phase sit beside the title, outside the facts", () => {
  const html = renderHeader({
    resource: { ...resource, namespace: "dev", status: "Ready", phase: "Provisioned" },
    listPath: kubeClustersListPath,
  });
  const [heading, facts] = html.split("<dl");
  assert.match(heading, />atlas<\/h2>.*>Ready<\/span>.*>Provisioned<\/span>/);
  assert.ok(heading.includes('href="/clusters?cluster=west&amp;status=Ready"'));
  assert.doesNotMatch(facts, /Status|Phase|Ready|Provisioned/);
  assert.doesNotMatch(facts, /Ownership/);
  assert.ok(facts.includes('href="/clusters?cluster=west"'));
  assert.ok(facts.includes('href="/clusters?cluster=west&amp;namespace=dev"'));
  assert.match(facts, />2d<\/time>/);
});

void test("ownership is a fact for managed and external resources", () => {
  const owner = { label: "Database owner", children: "app" };
  for (const managedByKmc of [true, false]) {
    const html = renderHeader({
      resource: { ...resource, managedByKmc, status: "Ready" },
      listPath: databasesListPath,
      children: createElement(PageHeaderFact, owner),
    });
    const [heading, facts] = html.split("<dl");
    const ownership = managedByKmc ? "kmc" : "external";
    assert.ok(!heading.includes(`>${ownership}<`));
    assert.ok(facts.includes(`<dt>Ownership</dt><dd>${ownership}</dd>`));
    assert.ok(facts.includes("<dt>Database owner</dt><dd>app</dd>"));
  }
});

void test("matching status and phase share one linked badge", () => {
  const html = renderHeader({
    resource: { ...resource, status: "Pending", phase: "Pending" },
    listPath: kubeClustersListPath,
  });
  assert.equal(html.match(/>Pending</g)?.length, 1);
  assert.ok(html.includes("cluster=west&amp;status=Pending"));
});

void test("phase links respect cluster scope and fixed image namespaces", () => {
  const gateway = renderHeader({
    resource: { ...resource, phase: "Ready" },
    listPath: transitGatewaysListPath,
  });
  assert.ok(gateway.includes("cluster=west&amp;phase=Ready"));
  assert.doesNotMatch(gateway, /<dt>Namespace/);

  const image = renderHeader({
    resource: { ...resource, namespace: "images", phase: "Bound" },
    listPath: imagesListPath,
    linkNamespace: false,
  });
  assert.ok(image.includes("<dt>Namespace</dt><dd>images</dd>"));
  assert.doesNotMatch(image, /namespace=images/);
});

void test("resource-specific facts keep a placeholder for an unowned VM", () => {
  const owner = { label: "Owner", children: null };
  const html = renderHeader({
    resource: { ...resource, namespace: "dev", status: "Running" },
    listPath: vmsListPath,
    children: createElement(PageHeaderFact, owner),
  });
  assert.ok(html.includes("<dt>Owner</dt><dd>—</dd>"));
});
