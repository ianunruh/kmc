import assert from "node:assert/strict";
import test from "node:test";
import { Checkbox, MantineProvider } from "@mantine/core";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ResourceTable, Table } from "~/ui/resource-table";

function renderTable(headers: ReactNode[], ...cells: ReactNode[]) {
  const props = { headers, children: createElement(Table.Tr, null, ...cells) };
  return renderToStaticMarkup(
    createElement(MantineProvider, null, createElement(ResourceTable, props)),
  );
}

void test("mobile field labels follow the visible columns when a cell is omitted", () => {
  const html = renderTable(
    ["Type", "Age", "Message"],
    createElement(Table.Td, null, "Warning"),
    false,
    createElement(Table.Td, null, "2h"),
    createElement(Table.Td, null, "Unavailable"),
  );
  assert.match(html, /<td[^>]*data-column="primary"[^>]*>Warning<\/td>/);
  assert.match(html, /<td[^>]*data-label="Age"[^>]*>2h<\/td>/);
  assert.match(html, /<td[^>]*data-label="Message"[^>]*>Unavailable<\/td>/);
  assert.doesNotMatch(html, /Select all/);
});

void test("selectable tables reuse their checkbox and identify the mobile row header", () => {
  const html = renderTable(
    [createElement(Checkbox, { id: "all-disks" }), "Name", "Phase", "Size", ""],
    createElement(Table.Td, null, createElement(Checkbox)),
    createElement(Table.Td, null, "root"),
    createElement(Table.Td, null, "Bound"),
    createElement(Table.Td, null, "10 Gi"),
    createElement(Table.Td, null, "Menu"),
  );
  assert.equal(html.match(/type="checkbox"/g)?.length, 2);
  assert.match(html, /<label[^>]*for="all-disks"[^>]*>Select all<\/label>/);
  assert.match(html, /<td[^>]*data-column="primary"[^>]*>root<\/td>/);
  assert.match(html, /<td[^>]*data-column="status"[^>]*>Bound<\/td>/);
  assert.match(html, /<td[^>]*data-column="actions"[^>]*>Menu<\/td>/);
});
