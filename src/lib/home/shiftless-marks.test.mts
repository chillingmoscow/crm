import assert from "node:assert/strict";
import test from "node:test";

import { pickShiftlessMarks, shiftlessMarksText, type ShiftlessMarkRow } from "./shiftless-marks.ts";

const TZ = "Europe/Moscow";
const row = (over: Partial<ShiftlessMarkRow> = {}): ShiftlessMarkRow => ({
  business_date: "2026-11-30",
  starts_at: "2026-11-30T16:52:00Z",
  employee_id: "e1",
  shift_id: null,
  status: "unplanned",
  source: "workstation",
  reviewed_by: null,
  ...over,
});
const names = new Map([["e1", "Иван Петров"], ["e2", "Анна"]]);
const opts = { closedMonths: new Set<string>(), businessDay: "2026-11-30" };

test("одна отметка без смены: имя и время по поясу заведения", () => {
  const marks = pickShiftlessMarks([row()], names, opts);
  assert.deepEqual(shiftlessMarksText(marks, "2026-11-30", TZ), {
    title: "Отметка без смены: Иван Петров, 19:52",
    detail: "Поставьте смену в графике или не учитывайте отметку",
  });
});

test("в пункт попадают только нерешённые отметки станции без смены в открытых месяцах", () => {
  const rows = [
    row(),
    // Смену поставили позже — пересчёт дня привязал отметку к ней.
    row({ shift_id: "s1", status: "confirmed" }),
    // Отметка Quick Resto без графика — это не «отметка без смены».
    row({ source: "quickresto" }),
    // Управляющий уже решил.
    row({ reviewed_by: "u1", status: "ignored" }),
    // Повторный ввод ПИНа.
    row({ status: "ignored" }),
    // Закрытый месяц.
    row({ business_date: "2026-10-31", starts_at: "2026-10-31T17:00:00Z" }),
  ];
  const marks = pickShiftlessMarks(rows, names, { ...opts, closedMonths: new Set(["2026-10"]) });
  assert.equal(marks.length, 1);
  assert.equal(marks[0].date, "2026-11-30");
});

test("несколько отметок: число в заголовке, первые три по времени — в подробностях, прошлые дни с датой", () => {
  const rows = [
    row({ employee_id: "e2", starts_at: "2026-11-30T17:10:00Z" }),
    row({ business_date: "2026-11-28", starts_at: "2026-11-28T16:00:00Z" }),
    row(),
    row({ employee_id: "x", starts_at: "2026-11-30T18:00:00Z" }),
  ];
  const text = shiftlessMarksText(pickShiftlessMarks(rows, names, opts), "2026-11-30", TZ)!;
  assert.equal(text.title, "4\u00a0отметки без смены");
  assert.equal(text.detail, "Иван Петров, 28.11 19:00 · Иван Петров, 19:52 · Анна, 20:10 и ещё 1");
  assert.equal(shiftlessMarksText([], "2026-11-30", TZ), null);
});
