import assert from "node:assert/strict";
import { test } from "node:test";

import { supplyNumber } from "./number.ts";

test("номер накладной: знак номера один, слово «Накладная» не повторяется", () => {
  assert.equal(supplyNumber("ПН-880"), "№\u00a0ПН-880");
  assert.equal(supplyNumber("№ ПН-880"), "№\u00a0ПН-880");
  assert.equal(supplyNumber("Накладная №123"), "№\u00a0123");
  assert.equal(supplyNumber(""), "без номера");
  assert.equal(supplyNumber("Без номера"), "без номера");
  assert.equal(supplyNumber(null), "без номера");
});
