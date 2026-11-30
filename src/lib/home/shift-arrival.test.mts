import assert from "node:assert/strict";
import { test } from "node:test";

import { markCountsForShift, type ArrivalMark, type ArrivalShift } from "./shift-arrival.ts";

const DAY = "2026-11-30";
// Время — UTC, для правила неважен пояс: сравниваются моменты.
const at = (hhmm: string, day = DAY) => `${day}T${hhmm}:00.000Z`;
const evening: ArrivalShift = { id: "s-evening", startsAt: at("19:00"), endsAt: at("23:00"), userId: "u1", casualId: null };
const morning: ArrivalShift = { id: "s-morning", startsAt: at("09:00"), endsAt: at("12:00"), userId: "u1", casualId: null };
const userOf = (employeeId: string) => (employeeId === "e1" ? "u1" : undefined);
const mark = (patch: Partial<ArrivalMark>): ArrivalMark => ({
  shiftId: null,
  employeeId: "e1",
  businessDate: DAY,
  at: at("18:50"),
  endsAt: null,
  ...patch,
});
const counts = (m: ArrivalMark, s: ArrivalShift) => markCountsForShift(m, s, DAY, userOf);

test("отметка без смены в 08:00 — не приход на смену в 19:00", () => {
  assert.equal(counts(mark({ at: at("08:00") }), evening), false);
});

test("отметка без смены в 17:30 — приход на смену в 19:00", () => {
  assert.equal(counts(mark({ at: at("17:30") }), evening), true);
});

test("граница окна: ровно за 4 часа — да, на конце смены — нет", () => {
  assert.equal(counts(mark({ at: at("15:00") }), evening), true);
  assert.equal(counts(mark({ at: at("14:59") }), evening), false);
  assert.equal(counts(mark({ at: at("23:00") }), evening), false);
});

test("две смены в день: утренняя отметка — только утренней", () => {
  const m = mark({ at: at("08:55") });
  assert.equal(counts(m, morning), true);
  assert.equal(counts(m, evening), false);
});

test("привязанная — только к своей смене и в окне, того же дня", () => {
  assert.equal(counts(mark({ shiftId: "s-evening", at: at("19:05") }), evening), true);
  assert.equal(counts(mark({ shiftId: "s-morning", at: at("19:05") }), evening), false);
  // Смену передвинули: отметка осталась далеко от неё.
  assert.equal(counts(mark({ shiftId: "s-evening", at: at("09:00") }), evening), false);
  assert.equal(counts(mark({ shiftId: "s-evening", at: at("19:05"), businessDate: "2026-11-29" }), evening), false);
});

test("отметка без смены другого рабочего дня — нет", () => {
  assert.equal(counts(mark({ businessDate: "2026-11-29" }), evening), false);
});

test("чей приход: по пользователю карточки или по подменному", () => {
  assert.equal(counts(mark({ employeeId: "e2" }), evening), false);
  assert.equal(counts(mark({ employeeId: null }), evening), false);
  const casual: ArrivalShift = { ...evening, userId: null, casualId: "e2" };
  assert.equal(counts(mark({ employeeId: "e2" }), casual), true);
});

test("строка табеля, закончившаяся до начала смены, — приход на другую смену", () => {
  assert.equal(counts(mark({ at: at("16:00"), endsAt: at("18:30") }), evening), false);
  assert.equal(counts(mark({ at: at("16:00"), endsAt: at("20:30") }), evening), true);
});
