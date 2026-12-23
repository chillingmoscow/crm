// Показ обзора «Зарплаты»: до какого дня рисовать график и какие столбцы ведомости пусты.

/**
 * Сколько дней месяца рисовать на графике. Будущие дни ещё не наступили: это не ноль, а
 * отсутствие данных, линия на них обрывается. Сегодня без начислений — тоже ещё не ноль:
 * день не закончился. Но если на будущую дату сумма уже есть (итоги KPI стоят последним днём
 * месяца, премию можно записать заранее), график идёт до неё: такую сумму не прячем.
 * `asOf` — рабочая дата заведения.
 */
export function drawnDays(daily: { value: number }[], month: string, asOf: string | undefined): number {
  const current = asOf?.slice(0, 7);
  if (!asOf || !current || month < current) return daily.length;
  const lastWithValue = daily.reduce((last, day, i) => (day.value ? i + 1 : last), 0);
  if (month > current) return lastWithValue;
  return Math.max(Number(asOf.slice(8, 10)) - 1, lastWithValue);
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
