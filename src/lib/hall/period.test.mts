import { test } from "node:test";
import assert from "node:assert/strict";
import {
  dateGroupTitle, MAX_PERIOD_DAYS, monthPeriod, normalizePeriod, periodDates, periodKind, periodTitle, shiftPeriod, weekPeriod,
} from "./period.ts";

test("week: Monday to Sunday around the date", () => {
  assert.deepEqual(weekPeriod("2026-12-03"), { from: "2026-11-30", to: "2026-12-06" });
  assert.deepEqual(weekPeriod("2026-11-30"), { from: "2026-11-30", to: "2026-12-06" });
  assert.deepEqual(weekPeriod("2026-12-06"), { from: "2026-11-30", to: "2026-12-06" });
});

test("month: first to last day, leap year included", () => {
  assert.deepEqual(monthPeriod("2026-12-15"), { from: "2026-12-01", to: "2026-12-31" });
  assert.deepEqual(monthPeriod("2028-02-10"), { from: "2028-02-01", to: "2028-02-29" });
});

test("kind: day, week, month, custom", () => {
  assert.equal(periodKind({ from: "2026-12-02", to: "2026-12-02" }), "day");
  assert.equal(periodKind(weekPeriod("2026-12-03")), "week");
  assert.equal(periodKind(monthPeriod("2026-12-03")), "month");
  assert.equal(periodKind({ from: "2026-12-02", to: "2026-12-09" }), "custom");
  // Не весь месяц и не неделя — свой диапазон.
  assert.equal(periodKind({ from: "2026-12-01", to: "2026-12-30" }), "custom");
});

test("normalize: swaps dates, rejects bad and too long periods", () => {
  assert.deepEqual(normalizePeriod("2026-12-09", "2026-12-02"), { from: "2026-12-02", to: "2026-12-09" });
  assert.equal(normalizePeriod("2026-12-02", null), null);
  assert.equal(normalizePeriod("2026-13-40", "2026-12-02"), null);
  assert.equal(normalizePeriod("12/02", "2026-12-02"), null);
  const last = periodDates({ from: "2026-12-01", to: "2026-12-31" }).length;
  assert.equal(last, 31);
  assert.notEqual(normalizePeriod("2026-10-01", "2026-11-30"), null); // 61 день
  assert.notEqual(normalizePeriod("2026-10-01", "2026-12-01"), null); // 62 дня
  assert.equal(normalizePeriod("2026-10-01", "2026-12-02"), null);
  assert.equal(MAX_PERIOD_DAYS, 62);
});

test("shift: week by week, month by month, custom by its own length", () => {
  assert.deepEqual(shiftPeriod(weekPeriod("2026-12-03"), 1), { from: "2026-12-07", to: "2026-12-13" });
  assert.deepEqual(shiftPeriod(weekPeriod("2026-12-03"), -1), { from: "2026-11-23", to: "2026-11-29" });
  assert.deepEqual(shiftPeriod(monthPeriod("2026-12-03"), 1), { from: "2027-01-01", to: "2027-01-31" });
  assert.deepEqual(shiftPeriod(monthPeriod("2026-03-31"), -1), { from: "2026-02-01", to: "2026-02-28" });
  assert.deepEqual(shiftPeriod({ from: "2026-12-02", to: "2026-12-05" }, 1), { from: "2026-12-06", to: "2026-12-09" });
});

test("title: month, same month, across months and years", () => {
  assert.equal(periodTitle(monthPeriod("2026-12-03"), "2026-12-02"), "Декабрь 2026");
  assert.equal(periodTitle({ from: "2026-12-01", to: "2026-12-07" }, "2026-12-02"), "1 — 7 декабря");
  assert.equal(periodTitle({ from: "2026-11-30", to: "2026-12-06" }, "2026-12-02"), "30 ноября — 6 декабря");
  assert.equal(periodTitle({ from: "2026-12-28", to: "2027-01-03" }, "2026-12-02"), "28 декабря — 3 января 2027");
  assert.equal(periodTitle({ from: "2027-01-04", to: "2027-01-10" }, "2026-12-02"), "4 — 10 января 2027");
});

test("group title: weekday, date, today and tomorrow", () => {
  assert.equal(dateGroupTitle("2026-12-02", "2026-12-02"), "Среда, 2 декабря · сегодня");
  assert.equal(dateGroupTitle("2026-12-03", "2026-12-02"), "Четверг, 3 декабря · завтра");
  assert.equal(dateGroupTitle("2026-12-05", "2026-12-02"), "Суббота, 5 декабря");
});
