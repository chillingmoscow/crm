import { test } from "node:test";
import assert from "node:assert/strict";
import { cashCorrection, correctionTimes } from "./cash-correct.ts";

const r = (state: string, cashResolved = true) => ({ state, cashResolved }) as Parameters<typeof cashCorrection>[0];

test("исправить можно то, что заполнила касса, 7 рабочих дней", () => {
  assert.equal(cashCorrection(r("finished"), "2026-12-06", "2026-12-07"), "absent");
  assert.equal(cashCorrection(r("no_show"), "2026-11-30", "2026-12-07"), "came");
  assert.equal(cashCorrection(r("no_show"), "2026-11-29", "2026-12-07"), null);
  assert.equal(cashCorrection(r("finished", false), "2026-12-06", "2026-12-07"), null);
  assert.equal(cashCorrection(r("booked"), "2026-12-06", "2026-12-07"), null);
});

test("время прихода и ухода — по резерву, в пределах рабочего дня", () => {
  const w = correctionTimes({ startMin: 19 * 60, durationMin: 120 }, 9);
  assert.deepEqual([w.arrived, w.left], [19 * 60, 21 * 60]);
  assert.equal(w.options[0].value, 9 * 60);
  assert.equal(w.options.at(-1)?.value, 33 * 60 - 15);
  assert.equal(w.parse("01:30"), 25 * 60 + 30);
  assert.equal(w.parse("абв"), null);
  // Резерв до конца дня и дольше: уход — последняя возможная минута.
  assert.equal(correctionTimes({ startMin: 31 * 60, durationMin: 300 }, 9).left, 33 * 60 - 1);
});
