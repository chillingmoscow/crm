import { test } from "node:test";
import assert from "node:assert/strict";
import {
  businessDate, toDayMinutes, parseClock, parseDuration, formatClock, formatDuration,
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
