export const MISSING_AVERAGE_MESSAGE = "Quick Resto не вернул единый показатель среднего чека";

/** Отчёт среднего чека пришёл без единого показателя (так отвечает месяц без продаж). */
export function isMissingAverageError(error: unknown) {
  return error instanceof Error && error.message === MISSING_AVERAGE_MESSAGE;
}

/**
 * Месяц, в котором не было продаж, Quick Resto по среднему чеку не отвечает ничем, и
 * отчёт вечно оставался ошибкой. Средний чек такого месяца — 0, но только если остальные
 * отчёты того же месяца уже готовы и тоже пусты: алкоголь, выручка постоянных гостей и
 * их число — нули. Иначе сбой остаётся сбоем: пустой ответ среди живых продаж нулём не
 * заменяем.
 */
export function averageForMonthWithoutSales(
  siblings: { kind: string; state: string; metrics: { revenue?: number; guests?: number } | null }[],
): { average: number } | null {
  const done = (kind: string) =>
    siblings.find((r) => r.kind === kind && r.state === "ready")?.metrics ?? null;
  const alcohol = done("alcohol");
  const regular = done("regular_guests");
  if (!alcohol || !regular) return null;
  return alcohol.revenue === 0 && regular.revenue === 0 && regular.guests === 0
    ? { average: 0 }
    : null;
}
