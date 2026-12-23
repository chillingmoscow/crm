import { moscowDay, shiftDay } from "../banks/normalize.ts";

/** Раньше первого счёта операций быть не должно, но окно до него читаем: вдруг дату исправят на прошлую. */
export const HISTORY_START = "2000-01-01";
export const HISTORY_END = "2099-12-31";
/** Полное чтение — раз в сутки в 05:00 по Москве: смена закрыта, правок почти нет. */
const FULL_HOUR = 5;

export type AdeskWindow = { from: string; to: string; next: string | null };

const monthStart = (day: string) => `${day.slice(0, 7)}-01`;
const addMonths = (day: string, by: number) => new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1 + by, 1)).toISOString().slice(0, 10);

/**
 * Окно полного чтения, которое начинается с дня `from`: всё до первого месяца, дальше по месяцу,
 * последнее — всё после текущего месяца (плановые операции). Без пропусков и пересечений.
 */
export function windowAt(from: string, firstDay: string, today: string): AdeskWindow {
  const first = monthStart(firstDay), future = addMonths(today, 1);
  if (from < first) return { from: HISTORY_START, to: shiftDay(first, -1), next: first };
  if (from >= future) return { from, to: HISTORY_END, next: null };
  const next = addMonths(from, 1);
  return { from: monthStart(from), to: shiftDay(next, -1), next };
}

/**
 * Свежее, читается каждый проход: прошлый и текущий месяцы и всё, что позже. Правку суммы или счёта
 * старше поймает сверка остатков, правку статьи или описания — только суточное полное чтение.
 */
export function recentWindows(today: string): AdeskWindow[] {
  const previous = addMonths(today, -1), current = monthStart(today), future = addMonths(today, 1);
  return [
    { from: previous, to: shiftDay(current, -1), next: null },
    { from: current, to: shiftDay(future, -1), next: null },
    { from: future, to: HISTORY_END, next: null },
  ];
}

export function fullDue(readAt: string | null, now: Date): boolean {
  if (!readAt) return true;
  const shifted = (at: Date) => moscowDay(new Date(at.getTime() - FULL_HOUR * 3600_000));
  return shifted(new Date(readAt)) < shifted(now);
}
