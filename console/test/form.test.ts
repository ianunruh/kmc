import assert from "node:assert/strict";
import test from "node:test";
import { parseNamespacedBulkTargets } from "~/lib/bulk-action";
import { formText, formTexts } from "~/lib/form";

void test("text fields preserve blank values, whitespace and repeated entries", () => {
  const form = new FormData();
  assert.equal(formText(form, "mode"), "");
  assert.equal(formText(form, "mode", "manual"), "manual");
  form.set("mode", "");
  assert.equal(formText(form, "mode", "manual"), "");

  form.append("vpcName", " first ");
  assert.deepEqual(formTexts(form, "vpcName"), [" first "]);
  form.append("vpcName", "second");
  assert.equal(formText(form, "vpcName"), " first ");
  assert.deepEqual(formTexts(form, "vpcName"), [" first ", "second"]);
});

void test("file uploads cannot stand in for text fields or bulk targets", () => {
  const form = new FormData();
  const file = new File(["example"], "example.txt");
  form.set("name", file);
  form.append("vpcName", "first");
  form.append("vpcName", file);
  const badRequest = (err: unknown) => err instanceof Response && err.status === 400;
  assert.throws(() => formText(form, "name", "default"), badRequest);
  assert.throws(() => formTexts(form, "vpcName"), badRequest);
  assert.ok(parseNamespacedBulkTargets(file).error);
});

void test("bulk targets accept trimmed names and reject malformed identifiers", () => {
  const target = { cluster: "dev", namespace: "default", name: "vm" };
  const parse = (name: unknown) =>
    parseNamespacedBulkTargets(JSON.stringify([{ ...target, name }]));
  assert.deepEqual(parse(" vm ").targets, [target]);
  assert.ok(parse({ name: "vm" }).error);
  assert.ok(parse(["vm"]).error);
});
