import { test } from "node:test";
import assert from "node:assert/strict";

import { roundingSummary } from "./general-summary.ts";

test("округление сумм: что действует сейчас, с примером", () => {
  assert.equal(roundingSummary(0), "До целых, например 1 235 ₽");
  assert.equal(roundingSummary(1), "До десятых, например 1 234,6 ₽");
  assert.equal(roundingSummary(2), "До сотых, например 1 234,56 ₽");
});
