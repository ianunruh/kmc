import assert from "node:assert/strict";
import test from "node:test";
import { formatError } from "~/lib/errors";

void test("error messages follow nested causes once without stringifying objects", () => {
  const outer = new Error("request failed");
  const inner = { message: "timeout", cause: outer };
  outer.cause = { message: outer.message, cause: inner };
  assert.equal(formatError(outer), "request failed: timeout");
  assert.equal(formatError({ message: {}, cause: 503 }), "503");
  assert.equal(formatError({}), "Unknown error");
});
