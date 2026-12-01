import { test } from "node:test";
import assert from "node:assert/strict";
import {
  STATION_FACT_MIN,
  applyScheduleReviews,
  attendanceSourceAtDate,
  clocksOnPayrollShifts,
  reconcileAttendance,
  stationAttendance,
} from "./attendance.ts";
import type { AttendanceRule, PayEmployee, StationMark } from "./types.ts";
import type { Shift } from "../schedule/types.ts";

// Рабочий день 25.11 (Москва, начало дня в 6:00); смена 19:00–02:00.
const date = "2026-11-25", tz = "Europe/Moscow", hour = 6;
const staff: PayEmployee = {
  id: "e", account_id: "a", venue_id: "v", quickresto_id: 42, name: "Никита Волков",
  local_user_id: "u", role_name: "Мастер", model_id: "m", hired_on: null, experience_offset_months: 0,
  casual: false, attendance_source: "workstation", active: true, opening_balance: 0, opening_confirmed: true,
} as PayEmployee;
const shift = (patch: Partial<Shift> = {}) => ({
  id: "s", venue_id: "v", user_id: "u", payroll_employee_id: null, payroll_model_id: null,
  published: true, starts_at: "2026-11-25T16:00:00.000Z", ends_at: "2026-11-25T23:00:00.000Z",
  payroll_fact_id: -7, version: 1, role_id: "r", ...patch,
}) as unknown as Shift;
const mark = (patch: Partial<StationMark> = {}): StationMark => ({
  fact_id: STATION_FACT_MIN, employee_id: "e", business_date: date, shift_id: "s",
  marked_at: "2026-11-25T16:07:00.000Z", ...patch,
});

test("a station mark takes its start from the mark and its end from the shift", () => {
  const [row] = stationAttendance([mark()], [shift()], [staff], date, tz, hour);
  assert.equal(row.external_id, STATION_FACT_MIN);
  assert.equal(row.starts_at, "2026-11-25T16:07:00.000Z");
  assert.equal(row.ends_at, "2026-11-25T23:00:00.000Z");
  assert.equal(row.shift_id, "s");
  assert.equal(row.status, "confirmed");
  assert.equal(row.issue, null);
  assert.equal(row.employee_id, "e");
});

test("a station mark without a shift stays open for the manager", () => {
  const [row] = stationAttendance([mark({ shift_id: null })], [], [staff], date, tz, hour);
  assert.equal(row.status, "unplanned");
  assert.equal(row.ends_at, null);
  assert.equal(row.shift_id, null);
  assert.equal(row.issue, "Отметка без смены");
});

test("a shift put in the schedule later picks up the shiftless mark", () => {
  const [row] = stationAttendance([mark({ shift_id: null })], [shift()], [staff], date, tz, hour);
  assert.equal(row.shift_id, "s");
  assert.equal(row.status, "confirmed");
  assert.equal(row.ends_at, "2026-11-25T23:00:00.000Z");
});

test("a shiftless mark early on the day is linked to the only shift within four hours", () => {
  const [row] = stationAttendance([mark({ shift_id: null, marked_at: "2026-11-25T13:30:00.000Z" })],
    [shift()], [staff], date, tz, hour);
  assert.equal(row.shift_id, "s");
});

test("a shiftless mark far from the only shift is not guessed", () => {
  const [row] = stationAttendance([mark({ shift_id: null, marked_at: "2026-11-25T05:00:00.000Z" })],
    [shift()], [staff], date, tz, hour);
  assert.equal(row.shift_id, null);
  assert.equal(row.status, "unplanned");
});

test("a shift already held by another mark of the person is not taken twice", () => {
  const rows = stationAttendance([
    mark(),
    mark({ fact_id: STATION_FACT_MIN + 1, shift_id: null, marked_at: "2026-11-25T17:00:00.000Z" }),
  ], [shift()], [staff], date, tz, hour);
  // Повтор на уже отмеченную смену не учитывается и оплату дня не держит.
  assert.deepEqual(rows.map((r) => [r.shift_id, r.status]), [["s", "confirmed"], [null, "ignored"]]);
});

test("the shift goes to the person's earliest suitable mark", () => {
  // Отметился без смены в 19:03, смену поставили, потом снова ввёл ПИН в 19:40.
  const rows = stationAttendance([
    mark({ fact_id: STATION_FACT_MIN + 1, shift_id: "s", marked_at: "2026-11-25T16:40:00.000Z" }),
    mark({ shift_id: null, marked_at: "2026-11-25T16:03:00.000Z" }),
  ], [shift()], [staff], date, tz, hour);
  assert.deepEqual(rows.map((r) => [r.external_id, r.starts_at, r.shift_id, r.status]), [
    [STATION_FACT_MIN, "2026-11-25T16:03:00.000Z", "s", "confirmed"],
    [STATION_FACT_MIN + 1, "2026-11-25T16:40:00.000Z", null, "ignored"],
  ]);
});

test("an early shiftless mark does not take an evening shift; the mark before the shift does", () => {
  // 08:00 без смены; смену 18:00–23:00 поставили позже; ПИН в 17:50 записал отметку со сменой.
  const evening = shift({ starts_at: "2026-11-25T15:00:00.000Z", ends_at: "2026-11-25T20:00:00.000Z" });
  const rows = stationAttendance([
    mark({ shift_id: null, marked_at: "2026-11-25T05:00:00.000Z" }),
    mark({ fact_id: STATION_FACT_MIN + 1, shift_id: "s", marked_at: "2026-11-25T14:50:00.000Z" }),
  ], [evening], [staff], date, tz, hour);
  assert.deepEqual(rows.map((r) => [r.starts_at, r.shift_id, r.status, r.issue]), [
    ["2026-11-25T05:00:00.000Z", null, "unplanned", "Отметка без смены"],
    ["2026-11-25T14:50:00.000Z", "s", "confirmed", null],
  ]);
  // Отметка, записанная на смену, но дальше 4 часов от неё, смену не держит.
  const [far] = stationAttendance([mark({ marked_at: "2026-11-25T05:00:00.000Z" })], [evening], [staff], date, tz, hour);
  assert.deepEqual([far.shift_id, far.status], [null, "unplanned"]);
});

test("a recorded shift moved to another working day is not kept; the mark is relinked by the rule", () => {
  const moved = shift({ starts_at: "2026-11-26T16:00:00.000Z", ends_at: "2026-11-26T23:00:00.000Z" });
  const [alone] = stationAttendance([mark()], [moved], [staff], date, tz, hour);
  assert.deepEqual([alone.shift_id, alone.status, alone.ends_at], [null, "unplanned", null]);
  const [relinked] = stationAttendance([mark()], [moved, shift({ id: "s2", starts_at: "2026-11-25T15:00:00.000Z" })],
    [staff], date, tz, hour);
  assert.equal(relinked.shift_id, "s2");
});

test("marked_at keeps the database precision on its way to the timesheet", () => {
  // PostgREST отдаёт микросекунды; Date обрезал бы их, и табель не узнал бы отметку.
  const raw = "2026-11-25T16:07:00.123456+00:00";
  const station = stationAttendance([mark({ marked_at: raw })], [shift({ ends_at: "2026-11-25T20:00:00.000Z" })], [staff], date, tz, hour);
  const { items } = reconcileAttendance([], [staff], [shift({ ends_at: "2026-11-25T20:00:00.000Z" })], date, tz, hour, station);
  const { items: input } = applyScheduleReviews({ items, missing: [] }, [], [], date, null);
  const sent = JSON.parse(JSON.stringify({ attendance: input })).attendance;
  assert.equal(sent[0].starts_at, raw);
  assert.equal(sent[0].external_id, STATION_FACT_MIN);
});

test("a casual worker on the station without a mark is paid by the schedule", () => {
  const casual = { ...staff, id: "c", casual: true, quickresto_id: null, local_user_id: null };
  const own = shift({ id: "cs", user_id: null, payroll_employee_id: "c", payroll_fact_id: -11, ends_at: "2026-11-25T20:00:00.000Z" } as Partial<Shift>);
  const reconciled = reconcileAttendance([], [casual], [own], date, tz, hour, []);
  const { items, missing, marks } = applyScheduleReviews(reconciled, [own], [], date, null);
  assert.deepEqual(items.map((i) => [i.external_id, i.shift_id, i.status]), [[-11, "cs", "confirmed"]]);
  assert.deepEqual(missing, []);
  assert.equal(marks.cs.state, "scheduled");
});

test("a mark linked to an unpublished or moved shift is relinked by the rule", () => {
  const [row] = stationAttendance([mark({ shift_id: "gone" })], [shift()], [staff], date, tz, hour);
  assert.equal(row.shift_id, "s");
});

test("marks of people whose arrival is not counted by the station are skipped", () => {
  for (const source of ["quickresto", "schedule", "excluded"] as const) {
    const rows = stationAttendance([mark()], [shift()], [{ ...staff, attendance_source: source }], date, tz, hour);
    assert.equal(rows.length, 0, source);
  }
});

test("with the station source Quick Resto clock-ins are dropped and the station mark counts", () => {
  const station = stationAttendance([mark()], [shift({ ends_at: "2026-11-25T20:00:00.000Z" })], [staff], date, tz, hour);
  const { items, missing } = reconcileAttendance(
    [{ id: 1, owner: { id: 42 }, startTime: Date.parse("2026-11-25T16:01:00.000Z"), endTime: Date.parse("2026-11-25T20:00:00.000Z") }],
    [staff], [shift({ ends_at: "2026-11-25T20:00:00.000Z" })], date, tz, hour, station,
  );
  assert.deepEqual(items.map((i) => i.external_id), [STATION_FACT_MIN]);
  assert.deepEqual(missing, []);
});

test("a finished shift without a station mark is missing", () => {
  const { items, missing } = reconcileAttendance(
    [], [staff], [shift({ ends_at: "2026-11-25T20:00:00.000Z" })], date, tz, hour, [],
  );
  assert.deepEqual(items, []);
  assert.deepEqual(missing.map((m) => m.shift.id), ["s"]);
});

test("a casual worker on the station clocks in on payroll shifts even without a Quick Resto code", () => {
  assert.equal(clocksOnPayrollShifts({ ...staff, casual: true, quickresto_id: null }), true);
  assert.equal(clocksOnPayrollShifts({ ...staff, casual: true, quickresto_id: null, attendance_source: "quickresto" }), false);
  const casual = { ...staff, id: "c", casual: true, quickresto_id: null, local_user_id: null };
  const own = shift({ id: "cs", user_id: null, payroll_employee_id: "c", ends_at: "2026-11-25T20:00:00.000Z" } as Partial<Shift>);
  const station = stationAttendance([mark({ employee_id: "c", shift_id: "cs" })], [own], [casual], date, tz, hour);
  const { items, missing } = reconcileAttendance([], [casual], [own], date, tz, hour, station);
  // Только отметка — без второй строки «по графику».
  assert.deepEqual(items.map((i) => [i.external_id, i.shift_id]), [[STATION_FACT_MIN, "cs"]]);
  assert.deepEqual(missing, []);
});

test("the default source switches to the station from the venue's transition date", () => {
  const rules: AttendanceRule[] = [];
  assert.equal(attendanceSourceAtDate(rules, "e", "2026-12-01", "2026-12-02"), "quickresto");
  assert.equal(attendanceSourceAtDate(rules, "e", "2026-12-02", "2026-12-02"), "workstation");
  assert.equal(attendanceSourceAtDate(rules, "e", "2026-12-05", null), "quickresto");
  const explicit: AttendanceRule[] = [{
    id: "r", employee_id: "e", source: "schedule", valid_from: "2026-11-01", reason: "По графику",
    created_by: null, created_at: "2026-11-01T00:00:00Z",
  }];
  assert.equal(attendanceSourceAtDate(explicit, "e", "2026-12-05", "2026-12-02"), "schedule");
});

test("a mark after the end of the only shift stays shiftless and never ends before it starts", () => {
  // Смена 19:00–02:00; забыл отметиться и ввёл ПИН в 02:30 (тот же рабочий день).
  const [late] = stationAttendance([mark({ shift_id: null, marked_at: "2026-11-25T23:30:00.000Z" })],
    [shift()], [staff], date, tz, hour);
  assert.deepEqual([late.shift_id, late.status, late.ends_at, late.issue], [null, "unplanned", null, "Отметка без смены"]);
  // Отметка ровно в конец смены — тоже без смены: окно [начало − 4 ч, конец).
  const [atEnd] = stationAttendance([mark({ shift_id: null, marked_at: "2026-11-25T23:00:00.000Z" })],
    [shift()], [staff], date, tz, hour);
  assert.equal(atEnd.status, "unplanned");
});

test("a shift moved earlier than its linked mark does not produce a confirmed row ending before it starts", () => {
  // Отметка 19:07 привязана к смене, смену потом передвинули на 12:00–18:00.
  const moved = shift({ starts_at: "2026-11-25T09:00:00.000Z", ends_at: "2026-11-25T15:00:00.000Z" });
  const rows = stationAttendance([mark()], [moved], [staff], date, tz, hour);
  for (const row of rows) {
    assert.ok(!(row.status === "confirmed" && row.ends_at && Date.parse(row.ends_at) < Date.parse(row.starts_at)));
  }
  assert.deepEqual(rows.map((r) => [r.shift_id, r.status]), [[null, "unplanned"]]);
});

test("the shift mark says where the arrival is counted: station marks are not labelled Quick Resto", () => {
  const ended = shift({ ends_at: "2026-11-25T20:00:00.000Z" });
  // Нет отметки у того, кто отмечается на станции.
  const none = applyScheduleReviews(reconcileAttendance([], [staff], [ended], date, tz, hour, []), [ended], [], date, null);
  assert.equal(none.marks.s.markSource, "workstation");
  assert.equal(none.marks.s.hasQuickResto, false);
  // Отметка станции на другую смену дня: смена не связана, но отметка — со станции.
  const other = shift({ id: "s2", starts_at: "2026-11-25T05:00:00.000Z", ends_at: "2026-11-25T08:00:00.000Z" });
  const station = stationAttendance([mark({ shift_id: null, marked_at: "2026-11-25T05:10:00.000Z" })], [ended, other], [staff], date, tz, hour);
  const linked = applyScheduleReviews(reconcileAttendance([], [staff], [ended, other], date, tz, hour, station), [ended, other], [], date, null);
  assert.equal(linked.marks.s.state, "missing");
  assert.equal(linked.marks.s.hasQuickResto, true);
  assert.equal(linked.marks.s.markSource, "workstation");
  // Тот, кто отмечается в Quick Resto, — по-прежнему «Quick Resto».
  const qr = { ...staff, attendance_source: "quickresto" as const };
  const qrNone = applyScheduleReviews(reconcileAttendance([], [qr], [ended], date, tz, hour, []), [ended], [], date, null);
  assert.equal(qrNone.marks.s.markSource, "quickresto");
});
