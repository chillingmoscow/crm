import assert from "node:assert/strict";
import { test } from "node:test";

import { emailChangeOutcome } from "./email-change.ts";

test("использованная ссылка: исход — по нынешней почте для входа", () => {
  assert.equal(emailChangeOutcome("new@example.com", "new@example.com"), "changed");
  assert.equal(emailChangeOutcome("New@Example.com ", "new@example.com"), "changed");
  assert.equal(emailChangeOutcome("old@example.com", "new@example.com"), "not_changed");
});

test("почту прочитать не удалось — исход не называем", () => {
  assert.equal(emailChangeOutcome(null, "new@example.com"), "unknown");
  assert.equal(emailChangeOutcome(undefined, "new@example.com"), "unknown");
  assert.equal(emailChangeOutcome("", "new@example.com"), "unknown");
});
