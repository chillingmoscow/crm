import { test } from "node:test";
import assert from "node:assert/strict";
import { clockAt, daysText, usualTime, usualTimeText, type Arrival } from "./usual-time.ts";

// Рабочий день с 9:00: 21:00 — 720 минут от начала, 00:30 — 930.
test("частые часы: дни и двухчасовое окно", () => {
  const a: Arrival[] = [[5, 720], [5, 750], [6, 780], [6, 700], [2, 300]];
  const u = usualTime(a)!;
  assert.deepEqual(u.days, [5, 6]);
  assert.equal(usualTimeText(a, 9), "обычно пт–сб, 20:30–22:30");
});

test("частые часы: меньше трёх визитов — привычки нет", () => {
  assert.equal(usualTime([[5, 720], [6, 720]]), null);
  assert.equal(usualTimeText([], 9), null);
});

test("частые часы: окно через полночь — часы заведения", () => {
  assert.equal(clockAt(930, 9), "00:30");
  assert.equal(clockAt(0, 9), "09:00");
  const a: Arrival[] = [[6, 900], [6, 930], [6, 960]];
  assert.equal(usualTimeText(a, 9), "обычно сб, 00:00–02:00");
});

test("дни недели: подряд — через тире", () => {
  assert.equal(daysText([5, 6]), "пт–сб");
  assert.equal(daysText([2, 5]), "вт, пт");
  assert.equal(daysText([1, 2, 3, 6]), "пн–ср, сб");
  assert.equal(daysText([7]), "вс");
});
