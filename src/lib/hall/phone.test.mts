import { test } from "node:test";
import assert from "node:assert/strict";
import { phoneKey } from "./phone.ts";

test("phoneKey normalizes", () => {
  assert.equal(phoneKey("8 916 482-42-18"), "9164824218");
  assert.equal(phoneKey("+7 (916) 4824218"), "9164824218");
  assert.equal(phoneKey("79164824218"), "9164824218");
});
test("phoneKey rejects non-phones", () => {
  assert.equal(phoneKey("@igor"), null);
  assert.equal(phoneKey("12345"), null);
  assert.equal(phoneKey(null), null);
});
