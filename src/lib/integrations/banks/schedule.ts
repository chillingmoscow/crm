import { shiftDay } from "./normalize.ts";

/** Банки проводят операции задним числом: Т‑Банк — до 3–4 дней. Столько перечитываем каждый проход. */
export const REREAD_DAYS = 4;
/**
 * Раз в сутки перечитываем глубже: правки и отмены, которые пришли ещё позже. Не сошедшиеся дни
 * старше этого срока перечитываются отдельно (`rereadProblemDays` в `sync.ts`).
 */
export const DEEP_REREAD_DAYS = 14;

/**
 * Что читать после дня `day`. История идёт по одному дню вперёд, без пропусков. Дошли до
 * сегодняшнего — возвращаемся на несколько дней назад, но не раньше даты начала загрузки.
 */
export function nextStep(day: string, today: string, syncFrom: string, deepReadOn: string | null): { next: string; complete: boolean; deep: boolean } {
  if (day < today) return { next: shiftDay(day, 1), complete: false, deep: false };
  const deep = deepReadOn !== today;
  const back = shiftDay(today, deep ? -DEEP_REREAD_DAYS : -REREAD_DAYS);
  return { next: back < syncFrom ? syncFrom : back, complete: true, deep };
}
