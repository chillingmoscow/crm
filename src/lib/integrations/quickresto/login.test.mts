import { test } from "node:test";
import assert from "node:assert/strict";
import { isQuickRestoLogin } from "./login.ts";

test("isQuickRestoLogin: a DNS label only", () => {
  for (const ok of ["nx815", "my-cafe", "A1", "a".repeat(63)]) assert.equal(isQuickRestoLogin(ok), true, ok);
  for (const bad of ["", "-x", "a.b", "evil.com/x", "a b", "a@b", "x#", "a".repeat(64), "кафе"]) assert.equal(isQuickRestoLogin(bad), false, bad);
});
