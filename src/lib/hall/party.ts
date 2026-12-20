// Число гостей, набранное с клавиатуры в поле между «−» и «+» (PartySizeInput).

/** Набранный текст → число гостей в пределах 1…max; пусто или не число — `null`
 *  (поле при уходе вернёт прежнее значение). 0 — 1, больше максимума — максимум. */
export function parsePartyInput(text: string, max: number): number | null {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return Math.min(Math.max(1, n), max);
}
