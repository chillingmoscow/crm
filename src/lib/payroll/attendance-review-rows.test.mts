import test from "node:test";
import assert from "node:assert/strict";
import {
  attendanceDecisionBlock,
  attendanceExplanation,
  attendanceReviewRows,
  attendanceStatusLabel,
  countsInAttendanceAttention,
  needsAttendanceReview,
  type AttendanceReviewInput,
} from "./attendance-review-rows.ts";
import { attendanceLabels } from "./types.ts";

const NOW = Date.parse("2026-11-19T12:00:00Z");
const shift = (id: string, starts: string, ends: string) => ({
  id,
  published: true,
  user_id: "u1",
  title: "Бармен",
  starts_at: starts,
  ends_at: ends,
}) as unknown as AttendanceReviewInput["plannedShifts"][number];
const base = (over: Partial<AttendanceReviewInput> = {}): AttendanceReviewInput => ({
  attendance: [],
  plannedShifts: [],
  sources: [],
  scheduleReviews: [],
  employees: [],
  timezone: "Europe/Moscow",
  dayStartHour: 9,
  ...over,
});
const pending = (input: AttendanceReviewInput, month = "2026-11") =>
  attendanceReviewRows(input, month, undefined, NOW).filter(needsAttendanceReview);

test("смена без отметки в проверенном дне ждёт решения", () => {
  const input = base({
    plannedShifts: [shift("s1", "2026-11-17T10:00:00Z", "2026-11-17T20:00:00Z")],
    sources: [{ business_date: "2026-11-17", state: "complete", error: null, synced_at: "2026-11-18T01:00:00Z", missing_shifts: ["s1"] }],
  });
  assert.deepEqual(pending(input).map((r) => r.id), ["s1"]);
});

test("решение по смене снимает её с проверки сразу, до пересчёта дня", () => {
  const input = base({
    plannedShifts: [shift("s1", "2026-11-17T10:00:00Z", "2026-11-17T20:00:00Z")],
    sources: [{ business_date: "2026-11-17", state: "pending", error: null, synced_at: "2026-11-18T01:00:00Z", missing_shifts: ["s1"] }],
    scheduleReviews: [{
      id: "r1",
      shift_id: "s1",
      business_date: "2026-11-17",
      employee_id: null,
      decision: "include",
      reason: "Был на смене",
      snapshot: { user_id: "u1", starts_at: "2026-11-17T10:00:00Z", ends_at: "2026-11-17T20:00:00Z" },
    }],
  });
  assert.equal(pending(input).length, 0);
});

test("день без данных Quick Resto не считается невыходом", () => {
  const input = base({
    plannedShifts: [shift("s1", "2026-11-17T10:00:00Z", "2026-11-17T20:00:00Z")],
  });
  assert.equal(pending(input).length, 0);
});

test("отметка без графика ждёт решения, подтверждённая — нет; другой месяц не считается", () => {
  const mark = (id: string, date: string, status: "unplanned" | "confirmed") => ({
    id, business_date: date, external_id: 1, employee_id: null, starts_at: `${date}T10:00:00Z`,
    ends_at: `${date}T18:00:00Z`, shift_id: null, role_name: "Бармен", status, issue: null,
    reviewed_by: null, review_reason: null, version: 1,
  });
  const input = base({
    attendance: [mark("a1", "2026-11-12", "unplanned"), mark("a2", "2026-11-13", "confirmed"), mark("a3", "2026-10-30", "unplanned")],
  });
  assert.deepEqual(pending(input).map((r) => r.id), ["a1"]);
  assert.deepEqual(pending(input, "2026-10").map((r) => r.id), ["a3"]);
});

const complete = (date: string, missing: string[] = []) => ({
  business_date: date, state: "complete", error: null, synced_at: "2026-11-18T01:00:00Z", missing_shifts: missing,
}) as AttendanceReviewInput["sources"][number];
const review = (decision: "include" | "exclude" | null) => ({
  id: "r1", shift_id: "s1", business_date: "2026-11-17", employee_id: null, decision, reason: "Основание",
  snapshot: { user_id: "u1", starts_at: "2026-11-17T10:00:00Z", ends_at: "2026-11-17T20:00:00Z" },
});

test("засчитанная по графику смена — выход, а не невыход", () => {
  const input = base({
    plannedShifts: [shift("s1", "2026-11-17T10:00:00Z", "2026-11-17T20:00:00Z")],
    sources: [complete("2026-11-17", ["s1"])],
    scheduleReviews: [review("include")],
  });
  const [row] = attendanceReviewRows(input, "2026-11", undefined, NOW);
  assert.equal(row.status, "confirmed");
  assert.equal(row.noShow, false);
  const [noShow] = attendanceReviewRows({ ...input, scheduleReviews: [review(null)] }, "2026-11", undefined, NOW);
  assert.equal(noShow.status, "ignored");
  assert.equal(noShow.noShow, true);
});

test("решение доступно по строке: открытая отметка — только «не учитывать», несвязанная — никакое", () => {
  const mark = (over: Record<string, unknown>) => ({
    id: "a1", business_date: "2026-11-12", external_id: 1, employee_id: "e1", starts_at: "2026-11-12T10:00:00Z",
    ends_at: "2026-11-12T18:00:00Z", shift_id: null, role_name: "Бармен", status: "unplanned", issue: null,
    reviewed_by: null, review_reason: null, version: 1, ...over,
  }) as unknown as AttendanceReviewInput["attendance"][number];
  const ctx = { canReviewSchedule: true };
  const row = (over: Record<string, unknown>) =>
    attendanceReviewRows(base({ attendance: [mark(over)] }), "2026-11", undefined, NOW)[0];
  assert.equal(attendanceDecisionBlock(row({}), "confirm", ctx), null);
  assert.equal(attendanceDecisionBlock(row({}), "ignore", ctx), null);
  const open = row({ status: "open", ends_at: null });
  assert.notEqual(attendanceDecisionBlock(open, "confirm", ctx), null);
  assert.equal(attendanceDecisionBlock(open, "ignore", ctx), null);
  const unlinked = row({ status: "unlinked", employee_id: null });
  assert.notEqual(attendanceDecisionBlock(unlinked, "confirm", ctx), null);
  assert.notEqual(attendanceDecisionBlock(unlinked, "ignore", ctx), null);
});

test("смену без отметки засчитывают только с правом на всё расписание", () => {
  const input = base({
    plannedShifts: [shift("s1", "2026-11-17T10:00:00Z", "2026-11-17T20:00:00Z")],
    sources: [complete("2026-11-17", ["s1"])],
  });
  const [row] = attendanceReviewRows(input, "2026-11", undefined, NOW);
  assert.equal(attendanceDecisionBlock(row, "confirm", { canReviewSchedule: true }), null);
  assert.notEqual(attendanceDecisionBlock(row, "confirm", { canReviewSchedule: false }), null);
  assert.equal(attendanceDecisionBlock(row, "ignore", { canReviewSchedule: false }), null);
});

const STATION = 9_000_000_000_000_001;
const stationMark = (over: Record<string, unknown> = {}) => ({
  id: "m1", source: "workstation", business_date: "2026-11-17", external_id: STATION, employee_id: "e1",
  starts_at: "2026-11-17T16:52:00Z", ends_at: null, shift_id: null, role_name: "Хостес",
  status: "unplanned", issue: "Отметка без смены", reviewed_by: null, review_reason: null, version: 1, ...over,
}) as unknown as AttendanceReviewInput["attendance"][number];

test("отметка станции без смены — «На проверке», «Отметка без смены», не «уже идёт в зарплату»", () => {
  const rows = attendanceReviewRows(base({ attendance: [stationMark()] }), "2026-11", undefined, NOW);
  const pendingRows = rows.filter(needsAttendanceReview);
  assert.equal(pendingRows.length, 1);
  const [row] = pendingRows;
  assert.equal(row.issue, "Отметка без смены");
  assert.equal(row.source, "workstation");
  assert.equal(attendanceStatusLabel(row, attendanceLabels), "Отметка без смены");
  const text = attendanceExplanation(row);
  assert.match(text, /рабочей станции/);
  assert.doesNotMatch(text, /уже идёт в зарплату/);
  assert.doesNotMatch(text, /Quick Resto/);
  // Подтвердить нечего — нет ухода; «Не учитывать» можно.
  assert.match(attendanceDecisionBlock(row, "confirm", { canReviewSchedule: true }) ?? "", /поставьте смену/);
  assert.equal(attendanceDecisionBlock(row, "ignore", { canReviewSchedule: true }), null);
});

test("источник отметки станции определяется и без колонки source — по номеру записи", () => {
  const [row] = attendanceReviewRows(base({ attendance: [stationMark({ source: undefined })] }), "2026-11", undefined, NOW);
  assert.equal(row.source, "workstation");
  assert.equal(row.employee, "Рабочая станция · 9000000000000001");
});

test("отметка Quick Resto без графика по-прежнему «уже идёт в зарплату»", () => {
  const [row] = attendanceReviewRows(base({
    attendance: [stationMark({ source: "quickresto", external_id: 77, ends_at: "2026-11-17T23:00:00Z", issue: null })],
  }), "2026-11", undefined, NOW);
  assert.equal(attendanceStatusLabel(row, attendanceLabels), "Без графика");
  assert.match(attendanceExplanation(row), /уже идёт в зарплату/);
});

test("повторная отметка станции не ждёт решения и подписана понятно", () => {
  const [row] = attendanceReviewRows(base({
    attendance: [stationMark({ status: "ignored", issue: "Повторная отметка: смена уже отмечена" })],
  }), "2026-11", undefined, NOW);
  assert.equal(needsAttendanceReview(row), false);
  assert.equal(attendanceStatusLabel(row, attendanceLabels), "Повторная отметка");
  assert.match(attendanceExplanation(row), /уже отмечена/);
  // Повтор, который управляющий сам исключил с основанием, — обычное «Не учитывать».
  const [reviewed] = attendanceReviewRows(base({
    attendance: [stationMark({ status: "ignored", reviewed_by: "u9", review_reason: "Ошибка", issue: "Повторная отметка: смена уже отмечена" })],
  }), "2026-11", undefined, NOW);
  assert.equal(attendanceStatusLabel(reviewed, attendanceLabels), attendanceLabels.ignored);
});

test("смена без отметки после перехода на станцию — «нет отметки на рабочей станции»", () => {
  const employees = [{ id: "e1", local_user_id: "u1", name: "Иван" }] as unknown as AttendanceReviewInput["employees"];
  const input = base({
    employees,
    plannedShifts: [shift("s1", "2026-11-17T10:00:00Z", "2026-11-17T20:00:00Z")],
    sources: [complete("2026-11-17", ["s1"])],
  });
  const before = attendanceReviewRows({ ...input, settings: { station_marks_from: "2026-11-18" } }, "2026-11", undefined, NOW)[0];
  assert.equal(before.issue, "В Quick Resto нет отметки выхода");
  const after = attendanceReviewRows({ ...input, settings: { station_marks_from: "2026-11-17" } }, "2026-11", undefined, NOW)[0];
  assert.equal(after.issue, "Нет отметки о смене на рабочей станции");
  assert.match(attendanceExplanation(after), /на рабочей станции/);
  // Своё правило сотрудника «Quick Resto» важнее даты перехода заведения.
  const own = attendanceReviewRows({
    ...input,
    settings: { station_marks_from: "2026-11-17" },
    attendanceRules: [{ id: "r1", employee_id: "e1", source: "quickresto", valid_from: "2026-11-17", reason: "", created_by: null, created_at: "2026-11-17T00:00:00Z" }],
  }, "2026-11", undefined, NOW)[0];
  assert.equal(own.issue, "В Quick Resto нет отметки выхода");
});

test("главная: отметка станции без смены — отдельный пункт, в «N выходов ждут проверки» не входит", () => {
  const qr = {
    id: "q1", business_date: "2026-11-12", external_id: 1, employee_id: null, starts_at: "2026-11-12T10:00:00Z",
    ends_at: "2026-11-12T18:00:00Z", shift_id: null, role_name: "Бармен", status: "unplanned", issue: null,
    reviewed_by: null, review_reason: null, version: 1,
  } as unknown as AttendanceReviewInput["attendance"][number];
  const rows = attendanceReviewRows(base({ attendance: [stationMark(), qr] }), "2026-11", undefined, NOW);
  // На экране «Сверки» обе ждут решения…
  assert.deepEqual(rows.filter(needsAttendanceReview).map((r) => r.id).sort(), ["m1", "q1"]);
  // …а счётчик главной не считает отметку станции второй раз.
  assert.deepEqual(rows.filter(countsInAttendanceAttention).map((r) => r.id), ["q1"]);
  // Отметка станции со «спорной» сменой (несколько подходящих) — в общем счётчике.
  const deviation = attendanceReviewRows(base({ attendance: [stationMark({ status: "deviation", issue: "Несколько подходящих смен в графике" })] }),
    "2026-11", undefined, NOW);
  assert.equal(deviation.filter(countsInAttendanceAttention).length, 1);
});

test("переходная неделя: отметка станции рядом с отметкой Quick Resto той же смены — не проблема", () => {
  const rows = attendanceReviewRows(base({
    attendance: [
      stationMark({ status: "confirmed", shift_id: "s1", ends_at: "2026-11-25T23:00:00.000Z" }),
      { ...stationMark({ status: "confirmed", shift_id: "s1", ends_at: "2026-11-25T23:05:00.000Z" }), id: "qr", external_id: 77, source: "quickresto" },
    ],
  }), "2026-11", undefined, NOW);
  assert.equal(rows.filter(needsAttendanceReview).length, 0);
});
