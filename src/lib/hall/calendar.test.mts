import { test } from "node:test";
import assert from "node:assert/strict";
import {
  calendarDays, calendarRange, calendarTitle, dayLoadText, moreCount, rangeByDate, shiftAnchor, type HallRangeDay,
} from "./calendar.ts";

const day = (over: Partial<HallRangeDay> = {}): HallRangeDay => ({
  date: "2026-12-03", count: 1, guests: 2, events: 0, first: [], ...over,
});

test("week range: Monday to Sunday around the date", () => {
  assert.deepEqual(calendarRange("week", "2026-12-03"), { from: "2026-11-30", to: "2026-12-06" });
  // Понедельник и воскресенье — в своей неделе.
  assert.deepEqual(calendarRange("week", "2026-11-30"), { from: "2026-11-30", to: "2026-12-06" });
  assert.deepEqual(calendarRange("week", "2026-12-06"), { from: "2026-11-30", to: "2026-12-06" });
});

test("month range: from the first Monday to the last Sunday of the grid", () => {
  assert.deepEqual(calendarRange("month", "2026-12-15"), { from: "2026-11-30", to: "2027-01-03" });
  // Месяц с понедельника и по воскресенье: без соседних дней.
  assert.deepEqual(calendarRange("month", "2027-02-10"), { from: "2027-02-01", to: "2027-02-28" });
  // Самая длинная сетка — 6 недель, база принимает до 42 дней.
  const { from, to } = calendarRange("month", "2026-08-20");
  assert.equal(calendarDays(from, to).length, 42);
});

test("calendar days: every date from..to", () => {
  assert.deepEqual(calendarDays("2026-12-30", "2027-01-02"), ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
});

test("day load text: reservations and guests", () => {
  // Число и слово — через неразрывный пробел (countRu).
  const text = (d: HallRangeDay) => dayLoadText(d).replace(/\u00a0/g, " ");
  assert.equal(text(day({ count: 1, guests: 2 })), "1 резерв · 2 гостя");
  assert.equal(text(day({ count: 5, guests: 23 })), "5 резервов · 23 гостя");
  assert.equal(text(day({ count: 2, guests: 1 })), "2 резерва · 1 гость");
  assert.equal(text(day({ count: 11, guests: 25 })), "11 резервов · 25 гостей");
});

test("more count: reservations beyond the first lines", () => {
  assert.equal(moreCount(day({ count: 5, first: [{ time: "19:00", name: "А", event: false }, { time: "19:30", name: null, event: false }, { time: "20:00", name: "Б", event: true }] })), 2);
  assert.equal(moreCount(day({ count: 1, first: [{ time: "19:00", name: "А", event: false }] })), 0);
});

test("range by date: map of days, unknown shapes ignored", () => {
  const m = rangeByDate([day({ date: "2026-12-01" }), day({ date: "2026-12-05", count: 3 })]);
  assert.equal(m.get("2026-12-05")?.count, 3);
  assert.equal(m.get("2026-12-02"), undefined);
});

test("shift anchor: week by 7 days, month to the first of the next/previous month", () => {
  assert.equal(shiftAnchor("week", "2026-12-03", 1), "2026-12-10");
  assert.equal(shiftAnchor("week", "2026-12-03", -1), "2026-11-26");
  assert.equal(shiftAnchor("month", "2026-12-15", 1), "2027-01-01");
  assert.equal(shiftAnchor("month", "2026-12-15", -1), "2026-11-01");
});

test("calendar title: week span or month name", () => {
  assert.equal(calendarTitle("week", "2026-12-03"), "30 ноября – 6 декабря");
  assert.equal(calendarTitle("week", "2026-12-10"), "7–13 декабря");
  assert.equal(calendarTitle("week", "2026-12-30"), "28 декабря – 3 января");
  assert.equal(calendarTitle("month", "2026-12-15"), "Декабрь 2026");
});
