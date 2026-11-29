import { test } from "node:test";
import assert from "node:assert/strict";
import {
  businessDate, businessDayEndMin, toDayMinutes, parseClock, parseDuration, formatClock, formatDuration, dayMinutesToIso,
} from "./time.ts";

const TZ = "Europe/Moscow";

test("businessDate after midnight", () => {
  assert.equal(businessDate("2026-11-29T01:30:00+03:00", TZ, 9), "2026-11-28");
  assert.equal(businessDate("2026-11-28T12:00:00+03:00", TZ, 9), "2026-11-28");
  assert.equal(businessDate("2026-11-28T08:59:00+03:00", TZ, 9), "2026-11-27");
});
test("businessDate respects timezone, not UTC", () => {
  // 10:00 МСК; в UTC было бы 07:00 < 9 и вышло бы 27-е
  assert.equal(businessDate("2026-11-28T07:00:00Z", TZ, 9), "2026-11-28");
});
test("businessDate exactly at dayStartHour", () => {
  assert.equal(businessDate("2026-11-28T09:00:00+03:00", TZ, 9), "2026-11-28");
});
test("parseDuration boundaries", () => {
  assert.equal(parseDuration("30"), 30);
  assert.equal(parseDuration("0"), null);
  assert.equal(parseDuration("11"), null);
});
test("toDayMinutes", () => {
  assert.equal(toDayMinutes("2026-11-28T20:30:00+03:00", "2026-11-28", TZ), 1230);
  assert.equal(toDayMinutes("2026-11-29T01:30:00+03:00", "2026-11-28", TZ), 1530);
});
test("parseClock", () => {
  assert.equal(parseClock("2310"), 1390);
  assert.equal(parseClock("23:10"), 1390);
  assert.equal(parseClock("23.10"), 1390);
  assert.equal(parseClock("0:30"), 1470);
  assert.equal(parseClock("25:00"), null);
  assert.equal(parseClock("23"), null);
  assert.equal(parseClock("12:60"), null);
});
test("parseClock: night is before the venue's day start", () => {
  assert.equal(parseClock("0730", 9), 1890);
  assert.equal(parseClock("0930", 9), 570);
  assert.equal(parseClock("0859", 9), 539 + 1440);
  assert.equal(parseClock("0130", 9), 1530);
  assert.equal(parseClock("0730"), 450);
  assert.equal(parseClock("1130", 12), 690 + 1440);
});
test("parseDuration", () => {
  assert.equal(parseDuration("2,5"), 150);
  assert.equal(parseDuration("2:15"), 135);
  assert.equal(parseDuration("90"), 90);
  assert.equal(parseDuration("10"), 600);
  assert.equal(parseDuration("20"), null);
  assert.equal(parseDuration("abc"), null);
});
test("format", () => {
  assert.equal(formatClock(1390), "23:10");
  assert.equal(formatClock(1530), "01:30");
  assert.equal(formatDuration(150), "2 ч 30 мин");
  assert.equal(formatDuration(120), "2 ч");
  assert.equal(formatDuration(45), "45 мин");
});

test("dayMinutesToIso is the inverse of toDayMinutes", () => {
  assert.equal(dayMinutesToIso("2026-11-28", 1390, TZ), "2026-11-28T20:10:00.000Z");
  // 01:30 после полуночи — уже 29-е по календарю.
  assert.equal(dayMinutesToIso("2026-11-28", 1530, TZ), "2026-11-28T22:30:00.000Z");
  for (const min of [600, 1200, 1439, 1440, 1530, 1700]) {
    assert.equal(toDayMinutes(dayMinutesToIso("2026-11-28", min, TZ), "2026-11-28", TZ), min);
  }
  assert.equal(dayMinutesToIso("2026-11-28", 600, "Asia/Kolkata"), "2026-11-28T04:30:00.000Z");
  // Перевод часов: 22:00 по Берлину до и после перехода на зимнее время.
  assert.equal(dayMinutesToIso("2026-10-24", 1320, "Europe/Berlin"), "2026-10-24T20:00:00.000Z");
  assert.equal(dayMinutesToIso("2026-10-25", 1320, "Europe/Berlin"), "2026-10-25T21:00:00.000Z");
});

test("business day ends where the next one starts (as crm_business_day_end)", () => {
  assert.equal(businessDayEndMin(9), 33 * 60); // 09:00 следующего утра
  assert.equal(formatClock(businessDayEndMin(9) - 1), "08:59");
  // Последняя минута дня ещё его: «0859» при начале дня в 9 — этот же рабочий день.
  assert.equal(parseClock("0859", 9), businessDayEndMin(9) - 1);
});
