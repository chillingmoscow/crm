/**
 * Засчитывается ли отметка прихода (строка табеля или отметка «Отметить приход»
 * на станции) смене в «Смене сейчас». Правило одно с зарплатой (469
 * `ws_check_in_mark`, `src/lib/payroll/attendance.ts`) и с «Сменой сейчас»
 * станции (471 `station_home_shift`), с решениями 01.12.2026 (нижней границы нет):
 *   - отметка того же рабочего дня;
 *   - время прихода раньше конца смены — как бы рано человек ни пришёл;
 *   - привязана к этой смене, либо не привязана ни к какой и принадлежит
 *     сотруднику смены (подменный — по карточке зарплаты, сотрудник — по
 *     пользователю, связанному с карточкой); непривязанная достаётся самой
 *     ранней смене человека в этот день, которая кончается после отметки
 *     (при двух сменах утренняя отметка — приход на первую);
 *   - строка табеля, закончившаяся до начала смены, — приход на другую смену.
 * В переходную неделю приходят и отметки Quick Resto, и отметки станции —
 * засчитывается любая из них.
 * Чистый модуль — гоняется под `node --test`.
 */

export type ArrivalMark = {
  /** Смена, к которой привязана отметка; `null` — не привязана. */
  shiftId: string | null;
  /** Карточка зарплаты отметившегося; `null` — не связана. */
  employeeId: string | null;
  /** Рабочий день отметки. */
  businessDate: string;
  /** Приход (ISO). */
  at: string;
  /** Уход строки табеля (ISO); у отметки станции и открытой строки — `null`. */
  endsAt: string | null;
};

export type ArrivalShift = {
  id: string;
  startsAt: string;
  endsAt: string;
  userId: string | null;
  /** Подменный: карточка зарплаты смены. */
  casualId: string | null;
};

/**
 * `dayShifts` — смены рабочего дня (можно всех): по ним непривязанная отметка
 * уходит на более раннюю смену того же человека, если та кончается после неё.
 */
export function markCountsForShift(
  mark: ArrivalMark,
  shift: ArrivalShift,
  businessDay: string,
  userOf: (employeeId: string) => string | null | undefined,
  dayShifts: readonly ArrivalShift[] = [],
): boolean {
  if (mark.businessDate !== businessDay) return false;
  const at = Date.parse(mark.at);
  const start = Date.parse(shift.startsAt);
  if (at >= Date.parse(shift.endsAt)) return false;
  if (mark.endsAt && Date.parse(mark.endsAt) <= start) return false;
  if (mark.shiftId) return mark.shiftId === shift.id;
  if (!mark.employeeId) return false;
  const own = mark.employeeId === shift.casualId || (!!shift.userId && userOf(mark.employeeId) === shift.userId);
  if (!own) return false;
  const sameOwner = (other: ArrivalShift) =>
    (!!shift.userId && other.userId === shift.userId) || (!!shift.casualId && other.casualId === shift.casualId);
  return !dayShifts.some((other) =>
    other.id !== shift.id && sameOwner(other) &&
    Date.parse(other.startsAt) < start && Date.parse(other.endsAt) > at);
}
