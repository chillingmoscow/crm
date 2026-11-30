import test from "node:test";
import assert from "node:assert/strict";

import { previewLateness } from "./discipline.ts";

const rule = {
  enabled: true, late_enabled: true, late_grace: 5, late_step: 5, late_amount: 400, late_max: 5000,
  late_tiers: [{ minutes: 10, amount: 100 }, { minutes: 15, amount: 300 }],
};
const at = (minutes: number, r = rule) => previewLateness(minutes * 60, r);

test("lateness: warning, tiers, then the step formula from zero, capped", () => {
  assert.equal(at(5).kind, "warning");
  assert.deepEqual([6, 10, 11, 15, 16, 20, 21, 80].map((m) => at(m).amount), [100, 100, 300, 300, 1600, 1600, 2000, 5000]);
  assert.equal(at(7).tier?.minutes, 10);
  assert.equal(at(80).capped, true);
});

test("lateness: without tiers the old formula applies", () => {
  assert.equal(at(7, { ...rule, late_tiers: [] }).amount, 800);
  assert.equal(at(7, { ...rule, late_tiers: undefined as never }).amount, 800);
});
