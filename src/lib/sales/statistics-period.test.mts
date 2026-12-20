import test from "node:test";
import assert from "node:assert/strict";
import {
  ALL_TIME,
  addMonths,
  inRange,
  monthsBetween,
  periodFileSuffix,
  periodLabel,
  reportsWaitHours,
  periodRange,
  refreshMonths,
  type StatisticsPeriod,
} from "./statistics-period.ts";

const label = (m: string) => `m${m}`;
const custom = (from: string, to: string): StatisticsPeriod => ({ preset: "custom", from, to });

test("addMonths: переход через год в обе стороны", () => {
  assert.equal(addMonths("2026-01", -1), "2025-12");
  assert.equal(addMonths("2026-11", -11), "2025-12");
  assert.equal(addMonths("2026-12", 1), "2027-01");
});

test("monthsBetween: включительно, пусто при перевёрнутом диапазоне", () => {
  assert.deepEqual(monthsBetween("2025-11", "2026-02"), ["2025-11", "2025-12", "2026-01", "2026-02"]);
  assert.deepEqual(monthsBetween("2026-02", "2026-02"), ["2026-02"]);
  assert.deepEqual(monthsBetween("2026-03", "2026-02"), []);
});

test("periodRange: пресеты", () => {
  assert.deepEqual(periodRange(ALL_TIME, "2026-12"), { from: null, to: null });
  assert.deepEqual(periodRange({ ...ALL_TIME, preset: "year" }, "2026-12"), { from: "2026-01", to: "2026-12" });
  assert.deepEqual(periodRange({ ...ALL_TIME, preset: "prev-year" }, "2026-12"), { from: "2025-01", to: "2025-12" });
  assert.deepEqual(periodRange({ ...ALL_TIME, preset: "last-12" }, "2026-12"), { from: "2026-01", to: "2026-12" });
  assert.deepEqual(periodRange({ ...ALL_TIME, preset: "last-12" }, "2026-03"), { from: "2025-04", to: "2026-03" });
});

test("periodRange: свой диапазон — перепутанные концы переставляются, пустой конец — без границы", () => {
  assert.deepEqual(periodRange(custom("2025-06", "2024-02"), "2026-12"), { from: "2024-02", to: "2025-06" });
  assert.deepEqual(periodRange(custom("2025-06", ""), "2026-12"), { from: "2025-06", to: null });
  assert.deepEqual(periodRange(custom("мусор", "2025-06"), "2026-12"), { from: null, to: "2025-06" });
});

test("inRange: границы включительно, null — открыто", () => {
  const r = { from: "2025-01", to: "2025-12" };
  assert.equal(inRange("2025-01", r), true);
  assert.equal(inRange("2025-12", r), true);
  assert.equal(inRange("2024-12", r), false);
  assert.equal(inRange("2026-01", r), false);
  assert.equal(inRange("1999-01", { from: null, to: null }), true);
});

test("periodLabel: пресет, диапазон, один месяц, полуоткрытый", () => {
  assert.equal(periodLabel(ALL_TIME, "2026-12", label), "Всё время");
  assert.equal(periodLabel({ ...ALL_TIME, preset: "prev-year" }, "2026-12", label), "Прошлый год");
  assert.equal(periodLabel(custom("2024-03", "2025-06"), "2026-12", label), "m2024-03 – m2025-06");
  assert.equal(periodLabel(custom("2024-03", "2024-03"), "2026-12", label), "m2024-03");
  assert.equal(periodLabel(custom("2024-03", ""), "2026-12", label), "с m2024-03");
});

test("refreshMonths: будущее обрезается по текущий месяц", () => {
  const r = periodRange({ ...ALL_TIME, preset: "year" }, "2026-03");
  assert.deepEqual(refreshMonths(r, "2026-03", "2022-01"), ["2026-01", "2026-02", "2026-03"]);
});

test("refreshMonths: «всё время» начинается с самого раннего месяца данных", () => {
  assert.deepEqual(refreshMonths({ from: null, to: null }, "2022-03", "2022-01"), ["2022-01", "2022-02", "2022-03"]);
  assert.deepEqual(refreshMonths({ from: null, to: null }, "2022-03", null), []);
});

test("refreshMonths: период целиком в будущем — пусто", () => {
  assert.deepEqual(refreshMonths({ from: "2027-01", to: "2027-06" }, "2026-12", "2022-01"), []);
});

test("periodFileSuffix: короткое имя файла", () => {
  assert.equal(periodFileSuffix(ALL_TIME, "2026-12"), "");
  assert.equal(periodFileSuffix(custom("2024-03", "2025-06"), "2026-12"), "2024-03_2025-06");
  assert.equal(periodFileSuffix(custom("2024-03", "2024-03"), "2026-12"), "2024-03");
  assert.equal(periodFileSuffix({ ...ALL_TIME, preset: "year" }, "2026-12"), "2026-01_2026-12");
  assert.equal(periodFileSuffix(custom("2024-03", ""), "2026-12"), "с-2024-03");
});

test("reportsWaitHours: три отчёта на месяц, по 12 минут, не меньше часа", () => {
  assert.equal(reportsWaitHours(1), 1);
  assert.equal(reportsWaitHours(10), 6);
  assert.equal(reportsWaitHours(36), 22);
});
