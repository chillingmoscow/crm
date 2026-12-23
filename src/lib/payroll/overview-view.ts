// Показ обзора «Зарплаты»: до какого дня рисовать график и какие столбцы ведомости пусты.

/**
 * Сколько дней месяца рисовать на графике. Будущие дни ещё не наступили: это не ноль, а
 * отсутствие данных, линия на них обрывается. Сегодня без начислений — тоже ещё не ноль:
 * день не закончился. `asOf` — рабочая дата заведения.
 */
export function drawnDays(daily: { value: number }[], month: string, asOf: string | undefined): number {
  const current = asOf?.slice(0, 7);
  if (!asOf || !current || month < current) return daily.length;
  if (month > current) return 0;
  const today = Number(asOf.slice(8, 10));
  return daily[today - 1]?.value ? today : today - 1;
}

/** Столбцы, в которых у всех строк ноль: место в таблице отдаём имени. */
export function emptyColumns<T>(rows: T[], ids: readonly string[], value: (row: T, id: string) => number): string[] {
  return rows.length ? ids.filter((id) => rows.every((row) => !value(row, id))) : [];
}

/** Видимость столбцов: пустые скрыты, пока человек сам не включил их в настройке столбцов (`shown`). */
export function hideEmptyColumns(
  visibility: Record<string, boolean>,
  empty: readonly string[],
  shown: readonly string[],
): Record<string, boolean> {
  const hidden = empty.filter((id) => !shown.includes(id));
  return hidden.length ? { ...visibility, ...Object.fromEntries(hidden.map((id) => [id, false])) } : visibility;
}
