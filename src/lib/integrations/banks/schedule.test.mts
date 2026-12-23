import assert from "node:assert/strict";
import { test } from "node:test";
import { nextStep } from "./schedule.ts";
import { shiftDay } from "./normalize.ts";

test("история читается по одному дню, проход не считается завершённым", () => {
  assert.deepEqual(nextStep("2026-10-31", "2026-12-23", "2026-10-01", null), { next: "2026-11-01", complete: false, deep: false });
  assert.deepEqual(nextStep("2026-12-22", "2026-12-23", "2026-10-01", "2026-12-23"), { next: "2026-12-23", complete: false, deep: false });
});
test("после сегодняшнего дня — назад: раз в сутки на 14 дней, дальше на 4", () => {
  assert.deepEqual(nextStep("2026-12-23", "2026-12-23", "2026-10-01", "2026-12-22"), { next: "2026-12-09", complete: true, deep: true });
  assert.deepEqual(nextStep("2026-12-23", "2026-12-23", "2026-10-01", "2026-12-23"), { next: "2026-12-19", complete: true, deep: false });
});
test("без простоев каждый день перечитан и на 4-й, и на 14-й день", () => {
  const seen = new Set<number>();
  let day = "2026-11-01", deep: string | null = null;
  for (let today = "2026-11-01"; today <= "2026-12-23"; today = shiftDay(today, 1)) {
    // Два прохода в сутки: глубокий и обычный.
    for (let passes = 0; passes < 2;) {
      if (day === "2026-11-20" && today > day) seen.add((Date.parse(today) - Date.parse(day)) / 86400_000);
      const step = nextStep(day, today, "2026-11-01", deep);
      if (step.deep) deep = today;
      if (step.complete) passes++;
      day = step.next;
    }
  }
  assert.ok(seen.has(4) && seen.has(14), [...seen].join());
});
test("не раньше даты начала", () => {
  assert.equal(nextStep("2026-12-23", "2026-12-23", "2026-12-22", null).next, "2026-12-22");
  assert.equal(nextStep("2026-12-23", "2026-12-23", "2026-12-23", null).next, "2026-12-23");
});
test("за полгода с простоями ни один день не пропущен и каждый прочитан после окончания", () => {
  const start = "2026-07-01", end = "2026-12-23";
  const final = new Set<string>();
  /** Через сколько дней после окончания день перечитывали. */
  const reread = new Map<string, Set<number>>();
  let today = start, day = start, deep: string | null = null;
  for (let tick = 0; today <= end; tick++) {
    if (day < today) { final.add(day); reread.set(day, (reread.get(day) ?? new Set()).add((Date.parse(today) - Date.parse(day)) / 86400_000)); }
    const step = nextStep(day, today, start, deep);
    if (step.deep) deep = today;
    day = step.next;
    // Сутки проходят неровно: иногда сразу, иногда с простоем в неделю.
    if (step.complete) today = shiftDay(today, tick % 11 === 0 ? 7 : 1);
  }
  for (let d = start; d < shiftDay(today, -8); d = shiftDay(d, 1)) assert.ok(final.has(d), `пропущен ${d}`);
  // Глубокий проход раз в сутки: поздняя правка банка видна, даже если между проходами был простой.
  for (let d = shiftDay(start, 15); d < shiftDay(today, -22); d = shiftDay(d, 1)) assert.ok([...reread.get(d)!].some((n) => n > 4 && n <= 14), `не перечитан глубоко ${d}`);
});
