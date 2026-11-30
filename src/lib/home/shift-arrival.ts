/**
 * Засчитывается ли отметка прихода (строка табеля или отметка «Отметить приход»
 * на станции) смене в «Смене сейчас». Правило одно с зарплатой (467
 * `ws_check_in_mark`, `src/lib/payroll/attendance.ts`) и с «Сменой сейчас»
 * станции (469 `station_home_shift`):
 *   - отметка того же рабочего дня;
 *   - время прихода в окне [начало смены − 4 ч, конец смены);
 *   - привязана к этой смене, либо не привязана ни к какой и принадлежит
 *     сотруднику смены (подменный — по карточке зарплаты, сотрудник — по
 *     пользователю, связанному с карточкой);
 *   - строка табеля, закончившаяся до начала смены, — приход на другую смену.
 * Чистый модуль — гоняется под `node --test`.
 */

/** До начала смены отметка ещё считается приходом на неё. */
export const ARRIVAL_WINDOW_MS = 4 * 3_600_000;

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

export function markCountsForShift(
  mark: ArrivalMark,
  shift: ArrivalShift,
  businessDay: string,
  userOf: (employeeId: string) => string | null | undefined,
): boolean {
  if (mark.businessDate !== businessDay) return false;
  const at = Date.parse(mark.at);
  const start = Date.parse(shift.startsAt);
  if (at < start - ARRIVAL_WINDOW_MS || at >= Date.parse(shift.endsAt)) return false;
  if (mark.endsAt && Date.parse(mark.endsAt) <= start) return false;
  if (mark.shiftId) return mark.shiftId === shift.id;
  if (!mark.employeeId) return false;
  return mark.employeeId === shift.casualId || (!!shift.userId && userOf(mark.employeeId) === shift.userId);
}
