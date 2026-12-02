import { test } from "node:test";
import assert from "node:assert/strict";
import {
  STATION_FACT_MIN,
  applyScheduleReviews,
  attendanceSourceAtDate,
  clocksOnPayrollShifts,
  reconcileAttendance,
  stationAttendance,
  withoutDuplicateStationFacts,
} from "./attendance.ts";
import type { AttendanceRule, PayEmployee, RoleMarkRule, StationMark } from "./types.ts";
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

test("a shiftless mark early on the day is linked to the only shift", () => {
  const [row] = stationAttendance([mark({ shift_id: null, marked_at: "2026-11-25T13:30:00.000Z" })],
    [shift()], [staff], date, tz, hour);
  assert.equal(row.shift_id, "s");
});

test("there is no lower bound: a shiftless mark at 08:00 is linked to the shift placed later at 19:00", () => {
  const [row] = stationAttendance([mark({ shift_id: null, marked_at: "2026-11-25T05:00:00.000Z" })],
    [shift()], [staff], date, tz, hour);
  assert.deepEqual([row.shift_id, row.status, row.starts_at, row.ends_at],
    ["s", "confirmed", "2026-11-25T05:00:00.000Z", "2026-11-25T23:00:00.000Z"]);
});

test("a mark six hours early (general cleaning) is the arrival for that shift", () => {
  const [row] = stationAttendance([mark({ marked_at: "2026-11-25T10:00:00.000Z" })], [shift()], [staff], date, tz, hour);
  assert.deepEqual([row.shift_id, row.status], ["s", "confirmed"]);
});

test("two shifts a day: a mark before both takes the first, a mark after the first ends takes the second", () => {
  const morning = shift({ id: "m1", starts_at: "2026-11-25T06:00:00.000Z", ends_at: "2026-11-25T10:00:00.000Z", payroll_fact_id: -8 } as Partial<Shift>);
  const rows = stationAttendance([
    mark({ shift_id: null, marked_at: "2026-11-25T05:30:00.000Z" }),
    mark({ fact_id: STATION_FACT_MIN + 1, shift_id: null, marked_at: "2026-11-25T12:00:00.000Z" }),
  ], [shift(), morning], [staff], date, tz, hour);
  assert.deepEqual(rows.map((r) => [r.shift_id, r.status]), [["m1", "confirmed"], ["s", "confirmed"]]);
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

test("an early shiftless mark takes the evening shift; a later mark on it is a repeat", () => {
  // 08:00 без смены; смену 18:00–23:00 поставили позже; отметка со сменой в 17:50 (так бывает
  // только после правки графика: сама отметка отдала бы смену утренней) — повторная.
  const evening = shift({ starts_at: "2026-11-25T15:00:00.000Z", ends_at: "2026-11-25T20:00:00.000Z" });
  const rows = stationAttendance([
    mark({ shift_id: null, marked_at: "2026-11-25T05:00:00.000Z" }),
    mark({ fact_id: STATION_FACT_MIN + 1, shift_id: "s", marked_at: "2026-11-25T14:50:00.000Z" }),
  ], [evening], [staff], date, tz, hour);
  assert.deepEqual(rows.map((r) => [r.starts_at, r.shift_id, r.status]), [
    ["2026-11-25T05:00:00.000Z", "s", "confirmed"],
    ["2026-11-25T14:50:00.000Z", null, "ignored"],
  ]);
  // Отметка, записанная на смену задолго до неё, смену держит.
  const [far] = stationAttendance([mark({ marked_at: "2026-11-25T05:00:00.000Z" })], [evening], [staff], date, tz, hour);
  assert.deepEqual([far.shift_id, far.status], ["s", "confirmed"]);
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

test("marks of people whose arrival is by schedule or excluded are skipped", () => {
  for (const source of ["schedule", "excluded"] as const) {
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

test("from role_marks_from the arrival source is set by the role only; personal rules do not apply", () => {
  const off: RoleMarkRule[] = [{ id: "m1", employee_id: "e", valid_from: "2026-12-02", marks: false, created_at: "2026-12-02T09:00:00Z" }];
  const own: AttendanceRule[] = [{
    id: "r", employee_id: "e", source: "excluded", valid_from: "2026-11-01", reason: "Своё",
    created_by: null, created_at: "2026-11-01T00:00:00Z",
  }];
  const roles = (rules: RoleMarkRule[]) => ({ rules, from: "2026-12-02" });
  // До role_marks_from — по-старому: личное правило, затем заведение.
  assert.equal(attendanceSourceAtDate(own, "e", "2026-12-01", "2026-11-01", roles(off)), "excluded");
  assert.equal(attendanceSourceAtDate([], "e", "2026-12-01", "2026-11-01", roles(off)), "workstation");
  // С role_marks_from: должность не отмечает — по графику; личное правило не действует.
  assert.equal(attendanceSourceAtDate([], "e", "2026-12-02", "2026-11-01", roles(off)), "schedule");
  assert.equal(attendanceSourceAtDate(own, "e", "2026-12-09", null, roles(off)), "schedule");
  assert.equal(attendanceSourceAtDate(own, "e", "2026-12-09", "2026-11-01", roles([])), "workstation");
  assert.equal(attendanceSourceAtDate(own, "e", "2026-12-09", null, roles([])), "quickresto");
  // Другой сотрудник не затронут; включили обратно в тот же день — побеждает более поздняя версия.
  assert.equal(attendanceSourceAtDate([], "x", "2026-12-09", null, roles(off)), "quickresto");
  const back: RoleMarkRule[] = [...off, { id: "m2", employee_id: "e", valid_from: "2026-12-02", marks: true, created_at: "2026-12-02T10:00:00Z" }];
  assert.equal(attendanceSourceAtDate([], "e", "2026-12-09", null, roles(back)), "quickresto");
  // Без настроек должностей — как раньше.
  assert.equal(attendanceSourceAtDate(own, "e", "2026-12-09", null), "excluded");
});

test("a mark after the end of the only shift stays shiftless and never ends before it starts", () => {
  // Смена 19:00–02:00; забыл отметиться и ввёл ПИН в 02:30 (тот же рабочий день).
  const [late] = stationAttendance([mark({ shift_id: null, marked_at: "2026-11-25T23:30:00.000Z" })],
    [shift()], [staff], date, tz, hour);
  assert.deepEqual([late.shift_id, late.status, late.ends_at, late.issue], [null, "unplanned", null, "Отметка без смены"]);
  // Отметка ровно в конец смены — тоже без смены: приход раньше конца смены.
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

// Переходная неделя (до даты перехода 07.12.2026): приход по Quick Resto, сотрудники
// отмечаются и там, и на станции.
const qrStaff = { ...staff, attendance_source: "quickresto" as const };
const CUTOVER = "2026-12-07";
const ended = () => shift({ ends_at: "2026-11-25T20:00:00.000Z" });
const clock = (start: string) => ({
  id: 1, owner: { id: 42 }, startTime: Date.parse(start), endTime: Date.parse("2026-11-25T20:05:00.000Z"),
});

test("transition: a linked station mark goes to the timesheet next to the Quick Resto mark", () => {
  const station = stationAttendance([mark({ marked_at: "2026-11-25T16:03:00.000Z" })], [ended()], [qrStaff], date, tz, hour, CUTOVER);
  assert.deepEqual(station.map((r) => [r.shift_id, r.status, r.starts_at]), [["s", "confirmed", "2026-11-25T16:03:00.000Z"]]);
  const reconciled = reconcileAttendance([clock("2026-11-25T16:10:00.000Z")], [qrStaff], [ended()], date, tz, hour, station);
  assert.deepEqual(reconciled.items.map((i) => [i.external_id, i.shift_id, i.status]).sort(),
    [[1, "s", "confirmed"], [STATION_FACT_MIN, "s", "confirmed"]].sort());
  const { items, missing, marks } = applyScheduleReviews(reconciled, [ended()], [], date, null);
  assert.equal(items.length, 2);
  assert.deepEqual(missing, []);
  assert.equal(marks.s, undefined);
  // Опоздание считает база по самой ранней строке смены — 19:03, а не 19:10.
  const earliest = items.filter((i) => i.shift_id === "s").map((i) => i.starts_at).sort()[0];
  assert.equal(earliest, "2026-11-25T16:03:00.000Z");
});

test("transition: only a station mark — the shift counts, no missing mark", () => {
  const station = stationAttendance([mark()], [ended()], [qrStaff], date, tz, hour, CUTOVER);
  const { items, missing } = applyScheduleReviews(
    reconcileAttendance([], [qrStaff], [ended()], date, tz, hour, station), [ended()], [], date, null);
  assert.deepEqual(items.map((i) => [i.external_id, i.status]), [[STATION_FACT_MIN, "confirmed"]]);
  assert.deepEqual(missing, []);
});

test("transition: neither mark — the shift is missing a Quick Resto mark", () => {
  const { items, missing, marks } = applyScheduleReviews(
    reconcileAttendance([], [qrStaff], [ended()], date, tz, hour, []), [ended()], [], date, null);
  assert.deepEqual(items, []);
  assert.deepEqual(missing.map((m) => m.shift.id), ["s"]);
  assert.equal(marks.s.markSource, "quickresto");
});

test("transition: a shiftless station mark does not enter the timesheet and does not hold the pay", () => {
  assert.deepEqual(stationAttendance([mark({ shift_id: null })], [], [qrStaff], date, tz, hour, CUTOVER), []);
  // Отметка после конца смены — тоже без смены, тоже не в табель.
  assert.deepEqual(stationAttendance([mark({ shift_id: null, marked_at: "2026-11-25T21:00:00.000Z" })],
    [ended()], [qrStaff], date, tz, hour, CUTOVER), []);
  // Повторная (смена занята) — тоже нет.
  const rows = stationAttendance([
    mark(), mark({ fact_id: STATION_FACT_MIN + 1, shift_id: null, marked_at: "2026-11-25T17:00:00.000Z" }),
  ], [shift()], [qrStaff], date, tz, hour, CUTOVER);
  assert.deepEqual(rows.map((r) => r.external_id), [STATION_FACT_MIN]);
});

test("hours on screen: a station row next to a Quick Resto row of the same shift is not counted twice", () => {
  const day = { business_date: date, ends_at: "2026-11-25T20:00:00.000Z" };
  const rows = [
    { ...day, external_id: 1, employee_id: "e", shift_id: "s", status: "confirmed", starts_at: "2026-11-25T16:10:00.000Z", ends_at: "2026-11-25T20:05:00.000Z" },
    { ...day, external_id: STATION_FACT_MIN, employee_id: "e", shift_id: "s", status: "confirmed", starts_at: "2026-11-25T16:03:00.000Z" },
    { ...day, external_id: STATION_FACT_MIN + 1, employee_id: "e", shift_id: "s2", status: "confirmed", starts_at: "2026-11-25T16:00:00.000Z" },
    { ...day, external_id: -5, employee_id: "e", shift_id: "s3", status: "confirmed", starts_at: "2026-11-25T16:00:00.000Z" },
    { ...day, external_id: STATION_FACT_MIN + 2, employee_id: "e", shift_id: "s3", status: "confirmed", starts_at: "2026-11-25T16:00:00.000Z" },
  ];
  const kept = withoutDuplicateStationFacts(rows);
  assert.deepEqual(kept.map((r) => r.external_id), [1, STATION_FACT_MIN + 1, -5, STATION_FACT_MIN + 2]);
  // Приход на экране — более ранний из двух (как у штрафа), уход — кассы.
  assert.deepEqual([kept[0].starts_at, kept[0].ends_at], ["2026-11-25T16:03:00.000Z", "2026-11-25T20:05:00.000Z"]);
  // Исключённая отметка Quick Resto не прячет отметку станции.
  assert.equal(withoutDuplicateStationFacts([{ ...rows[0], status: "ignored" }, rows[1]]).length, 2);
});

test("hours on screen: a Quick Resto mark without a shift that overlaps the station row hides it too", () => {
  const station = { external_id: STATION_FACT_MIN, employee_id: "e", shift_id: "s", status: "confirmed", business_date: date,
    starts_at: "2026-11-25T16:03:00.000Z", ends_at: "2026-11-25T23:00:00.000Z" };
  // «Несколько подходящих смен» / незакрытая: shift_id null.
  const ambiguous = { ...station, external_id: 7, shift_id: null, status: "deviation", starts_at: "2026-11-25T16:20:00.000Z", ends_at: null };
  assert.deepEqual(withoutDuplicateStationFacts([ambiguous, station]).map((r) => [r.external_id, r.starts_at]),
    [[7, "2026-11-25T16:03:00.000Z"]]);
  // Отметка Quick Resto другого времени (утром, закрыта до прихода на станции) — не пара.
  const morning = { ...ambiguous, starts_at: "2026-11-25T06:00:00.000Z", ends_at: "2026-11-25T09:00:00.000Z" };
  assert.equal(withoutDuplicateStationFacts([morning, station]).length, 2);
  // Другой рабочий день — не пара.
  assert.equal(withoutDuplicateStationFacts([{ ...ambiguous, business_date: "2026-11-24" }, station]).length, 2);
});

test("transition only before the cutover: an explicit Quick Resto rule after it means the cash register only", () => {
  // В день перехода и позже — только касса.
  assert.deepEqual(stationAttendance([mark()], [ended()], [qrStaff], CUTOVER, tz, hour, CUTOVER), []);
  assert.deepEqual(stationAttendance([mark({ business_date: "2026-12-08" })], [ended()], [qrStaff], "2026-12-08", tz, hour, CUTOVER), []);
  // Заведение без даты перехода — тоже.
  assert.deepEqual(stationAttendance([mark()], [ended()], [qrStaff], date, tz, hour, null), []);
  assert.equal(stationAttendance([mark()], [ended()], [qrStaff], date, tz, hour, CUTOVER).length, 1);
});

test("a mark belongs to the first own shift ending after it; if that one is taken, it is a repeat", () => {
  const morning = shift({ id: "m1", starts_at: "2026-11-25T06:00:00.000Z", ends_at: "2026-11-25T10:00:00.000Z", payroll_fact_id: -8 } as Partial<Shift>);
  const rows = stationAttendance([
    mark({ shift_id: "m1", marked_at: "2026-11-25T05:50:00.000Z" }),
    // 07:00, утренняя ещё идёт и занята — повтор, на вечернюю не переходит.
    mark({ fact_id: STATION_FACT_MIN + 1, shift_id: null, marked_at: "2026-11-25T07:00:00.000Z" }),
  ], [shift(), morning], [staff], date, tz, hour);
  assert.deepEqual(rows.map((r) => [r.shift_id, r.status]), [["m1", "confirmed"], [null, "ignored"]]);
});

test("the payroll snapshot labels the shift by the employee's source, not by the mark found", () => {
  const station = stationAttendance([mark()], [ended()], [qrStaff], date, tz, hour, CUTOVER);
  const reviewed = applyScheduleReviews(
    reconcileAttendance([], [qrStaff], [ended()], date, tz, hour, station), [ended()],
    [{ shift_id: "s", employee_id: "e", decision: "include", reason: "QA", snapshot: {
      user_id: "u", payroll_employee_id: null, starts_at: "2026-11-25T16:00:00.000Z", ends_at: "2026-11-25T20:00:00.000Z",
    } } as never], date, null, { employees: [qrStaff] });
  assert.equal(reviewed.marks.s.markSource, "quickresto");
});
