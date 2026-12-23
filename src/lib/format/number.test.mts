import assert from "node:assert/strict";
import test from "node:test";

import { docNumber } from "./number.ts";

test("docNumber: один вид номера, лишний знак не удваивается", () => {
  assert.equal(docNumber("ИА2204"), "№\u00a0ИА2204");
  assert.equal(docNumber("№ПН-880"), "№\u00a0ПН-880");
  assert.equal(docNumber(3310), "№\u00a03310");
  assert.equal(docNumber(null), "без номера");
});
