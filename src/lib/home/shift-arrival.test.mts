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
const counts = (m: ArrivalMark, s: ArrivalShift, day: ArrivalShift[] = [morning, evening]) =>
  markCountsForShift(m, s, DAY, userOf, day);

test("отметка без смены в 08:00 — приход на смену в 19:00, если других смен нет (решение 01.12)", () => {
  assert.equal(counts(mark({ at: at("08:00") }), evening, [evening]), true);
  // Генеральная уборка за 6 часов до смены — тоже приход на неё.
  assert.equal(counts(mark({ at: at("13:00") }), evening, [evening]), true);
});

test("отметка без смены в 17:30 — приход на смену в 19:00", () => {
  assert.equal(counts(mark({ at: at("17:30") }), evening), true);
});

test("нижней границы нет; на конце смены и позже — нет", () => {
  assert.equal(counts(mark({ at: at("10:00") }), evening, [evening]), true);
  assert.equal(counts(mark({ at: at("23:00") }), evening), false);
  assert.equal(counts(mark({ at: at("23:30") }), evening), false);
});

test("две смены в день: утренняя отметка — только утренней, после её конца — вечерней", () => {
  const m = mark({ at: at("08:55") });
  assert.equal(counts(m, morning), true);
  assert.equal(counts(m, evening), false);
  const after = mark({ at: at("13:00") });
  assert.equal(counts(after, morning), false);
  assert.equal(counts(after, evening), true);
});

test("привязанная — только к своей смене и в окне, того же дня", () => {
  assert.equal(counts(mark({ shiftId: "s-evening", at: at("19:05") }), evening), true);
  assert.equal(counts(mark({ shiftId: "s-morning", at: at("19:05") }), evening), false);
  // Смену передвинули раньше отметки: отметка после конца смены не засчитывается.
  assert.equal(counts(mark({ shiftId: "s-morning", at: at("12:30") }), morning), false);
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

test("переходная неделя: отметка Quick Resto в табеле или отметка станции — любая засчитывается", () => {
  const qr = mark({ shiftId: "s-evening", at: at("19:10"), endsAt: at("23:05") });
  const station = mark({ shiftId: "s-evening", at: at("19:03") });
  assert.equal(counts(qr, evening), true);
  assert.equal(counts(station, evening), true);
});
