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
  // Рабочий день «сб», приход после полуночи — ночь с субботы на воскресенье.
  const a: Arrival[] = [[6, 900], [6, 930], [6, 960]];
  assert.equal(usualTimeText(a, 9), "обычно в ночь на вс, 00:00–02:00");
  // Окно через полночь, начинается вечером, — день остаётся рабочим днём.
  assert.equal(usualTimeText([[5, 870], [5, 880], [6, 875], [6, 870]], 9), "обычно пт–сб, 23:30–01:30");
  // Вс → «в ночь на пн».
  assert.equal(usualTimeText([[7, 960], [7, 970], [7, 980]], 9), "обычно в ночь на пн, 01:00–03:00");
});

test("дни недели: подряд — через тире", () => {
  assert.equal(daysText([5, 6]), "пт–сб");
  assert.equal(daysText([2, 5]), "вт, пт");
  assert.equal(daysText([1, 2, 3, 6]), "пн–ср, сб");
  assert.equal(daysText([7]), "вс");
});

test("частые часы: окно — по визитам частых дней, разовые визиты в другие дни не сдвигают", () => {
  // Пятница — четыре раза около 21:00 (720); по одному визиту пн–чт и вс около 14:00 (300).
  // По всем визитам окно ушло бы на 14:00; по частым дням — 21:00.
  const a: Arrival[] = [[5, 720], [5, 730], [5, 740], [5, 750], [1, 300], [2, 310], [3, 320], [4, 330], [7, 305]];
  assert.equal(usualTimeText(a, 9), "обычно пт, 21:00–23:00");
});
