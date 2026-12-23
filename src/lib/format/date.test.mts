import assert from "node:assert/strict";
import test from "node:test";

import { formatDateCell, formatDateFull, formatDayMonth, formatDayMonthShort, formatDayMonthTime } from "./date.ts";

const now = new Date("2026-11-20T12:00:00Z");

test("formatDateFull: голая дата — календарный день", () => {
  assert.equal(formatDateFull("2026-11-16"), "16.11.2026");
  assert.equal(formatDateCell(null), null);
});

test("formatDayMonth: момент времени считается в поясе заведения", () => {
  // 21:30 UTC 19 ноября — в Москве уже 20 ноября.
  assert.equal(formatDayMonth("2026-11-19T21:30:00Z", now, "Europe/Moscow"), "20 ноября");
  assert.equal(formatDayMonth("2026-11-19T21:30:00Z", now, "UTC"), "19 ноября");
});

test("formatDayMonthShort: короткий месяц, год только чужой", () => {
  assert.equal(formatDayMonthShort("2026-12-05", now), "5\u00a0дек");
  assert.equal(formatDayMonthShort("2027-01-05", now), "5\u00a0янв\u00a02027");
  assert.equal(formatDayMonthShort("2026-11-19T21:30:00Z", now, "Europe/Moscow"), "20\u00a0ноя");
  assert.equal(formatDayMonthShort(null), null);
});

test("formatDayMonthTime: день и время в поясе заведения", () => {
  assert.equal(formatDayMonthTime("2026-11-19T21:30:00Z", now, "Europe/Moscow"), "20 ноября, 00:30");
});

test("formatDateFull: момент в поясе заведения", () => {
  // 22:30 UTC 16-го — в Москве уже 17-е.
  assert.equal(formatDateFull("2026-11-16T22:30:00Z", "Europe/Moscow"), "17.11.2026");
  assert.equal(formatDateFull("2026-11-16T22:30:00Z", "UTC"), "16.11.2026");
});

test("formatDateFull: голая дата пояс не сдвигает", () => {
  assert.equal(formatDateFull("2026-11-16", "America/Los_Angeles"), "16.11.2026");
  assert.equal(formatDateFull("2026-11-16", "Asia/Kamchatka"), "16.11.2026");
});

test("formatDayMonthTime: «16 ноября, 14:05» в поясе", () => {
  assert.equal(
    formatDayMonthTime("2026-11-16T11:05:00Z", now, "Europe/Moscow"),
    "16 ноября, 14:05",
  );
  assert.equal(
    formatDayMonthTime("2026-11-16T22:30:00Z", now, "Europe/Moscow"),
    "17 ноября, 01:30",
  );
});

test("formatDayMonth: год только для другого года", () => {
  assert.equal(formatDayMonth("2026-03-08", now, "Europe/Moscow"), "8 марта");
  // Без «г.»: дата встаёт и в конец предложения, где точка уже есть.
  assert.equal(formatDayMonth("2025-03-08", now, "Europe/Moscow"), "8 марта 2025");
  assert.equal(formatDayMonthTime("2025-03-08T11:05:00Z", now, "Europe/Moscow"), "8 марта 2025, 14:05");
});

test("formatWeekdayDayMonth: день недели и дата", async () => {
  const { formatWeekdayDayMonth } = await import("./date.ts");
  assert.equal(formatWeekdayDayMonth("2026-11-27", now), "пятница, 27 ноября");
  // 22:30 UTC четверга — в Москве уже пятница.
  assert.equal(formatWeekdayDayMonth("2026-11-26T22:30:00Z", now, "Europe/Moscow"), "пятница, 27 ноября");
  assert.equal(formatWeekdayDayMonth("2025-12-31", now), "среда, 31 декабря 2025");
});

test("formatDateCell: короткий месяц, год только чужой, день недели по просьбе", () => {
  assert.equal(formatDateCell("2026-11-16", undefined, { now }), "16\u00a0ноя");
  assert.equal(formatDateCell("2025-05-09", undefined, { now }), "9\u00a0мая\u00a02025");
  assert.equal(formatDateCell("2026-11-16", "America/Los_Angeles", { now, weekday: true }), "16\u00a0ноя, пн");
  assert.equal(formatDateCell("2026-11-16T22:30:00Z", "Europe/Moscow", { now }), "17\u00a0ноя");
  assert.equal(formatDateCell("битая", undefined, { now }), null);
});
