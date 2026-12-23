/**
 * Пункт «Требует внимания» «Отметка без смены»: сотрудник отметил приход на
 * рабочей станции, а смены в графике у него нет — день не оплачивается, пока
 * управляющий не поставит смену или не исключит отметку в «Сверке отметок».
 *
 * Источник — табель (строки отметок станции), а не сами отметки: смену,
 * поставленную позже, к отметке привязывает только пересчёт дня, и в табеле
 * строка уже «подтверждена», а у отметки на станции смены по-прежнему нет.
 * Чистые функции — их гоняет `node --test`, запрос — в `attention.ts`.
 */

import { formatDateCell } from "../format/date.ts";
import { countRu } from "../format/plural.ts";

export type ShiftlessMarkRow = {
  business_date: string;
  starts_at: string;
  employee_id: string | null;
  shift_id: string | null;
  status: string;
  source: string | null;
  reviewed_by: string | null;
};

export type ShiftlessMark = { name: string; date: string; startsAt: string };

/**
 * Отметки станции без смены, по которым ещё нет решения, до текущего
 * рабочего дня включительно; по времени отметки.
 */
export function pickShiftlessMarks(
  rows: readonly ShiftlessMarkRow[],
  names: ReadonlyMap<string, string>,
  { businessDay }: { businessDay: string },
): ShiftlessMark[] {
  return rows
    .filter(
      (r) =>
        r.source === "workstation" &&
        r.status === "unplanned" &&
        !r.shift_id &&
        !r.reviewed_by &&
        r.business_date <= businessDay,
    )
    .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at))
    .map((r) => ({
      name: (r.employee_id && names.get(r.employee_id)) || "Сотрудник",
      date: r.business_date,
      startsAt: r.starts_at,
    }));
}

/** «Иван, 19:52»; не за текущий рабочий день — с датой: «Иван, 28 ноя, 19:52». */
export function shiftlessMarkLabel(mark: ShiftlessMark, businessDay: string, timeZone: string): string {
  const time = new Date(mark.startsAt).toLocaleTimeString("ru-RU", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
  });
  const day =
    mark.date === businessDay
      ? ""
      : `${formatDateCell(mark.date, undefined, { now: new Date(`${businessDay}T12:00:00Z`) })}, `;
  return `${mark.name}, ${day}${time}`;
}

/**
 * Одна отметка — «Отметка без смены: Иван, 19:52»; несколько — «3 отметки без
 * смены» и первые три в подробностях.
 */
export function shiftlessMarksText(
  marks: readonly ShiftlessMark[],
  businessDay: string,
  timeZone: string,
): { title: string; detail: string } | null {
  if (!marks.length) return null;
  const labels = marks.map((m) => shiftlessMarkLabel(m, businessDay, timeZone));
  if (labels.length === 1)
    return {
      title: `Отметка без смены: ${labels[0]}`,
      detail: "Поставьте смену в графике или не учитывайте отметку",
    };
  const shown = labels.length > 3 ? `${labels.slice(0, 3).join("; ")} и ещё ${labels.length - 3}` : labels.join("; ");
  return {
    title: `${countRu(labels.length, "отметка", "отметки", "отметок")} без смены`,
    detail: shown,
  };
}
