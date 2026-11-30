import { test } from "node:test";
import assert from "node:assert/strict";
import {
  STATION_FACT_MIN,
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
  assert.deepEqual(rows.map((r) => [r.shift_id, r.status]), [["s", "confirmed"], [null, "unplanned"]]);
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
