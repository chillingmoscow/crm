// Догрузка истории продаж для статистики и прогноза плана: по одному прошлому
// дню за тик, только когда очередь Quick Resto заведения пуста, — чтобы не
// тормозить загрузку сегодняшних смен. Идёт назад от последнего загруженного
// дня до HISTORY_FROM, заполняя пропуски (отдельные дни могли загрузить вручную),
// и останавливается, если Quick Resto историю не отдаёт или она кончилась.

/** Нижняя граница поиска; реальное начало находит остановка по пустым дням. */
export const HISTORY_FROM = "2020-01-01";
/** Столько подряд неудачных или пустых дней — Quick Resto не отдаёт историю, стоп. */
const STOP_AFTER_DAYS = 5;
const FAILED_TIMES = 3;

/** Состояние дня в sales_days: загружен, загружен пустым (нулевой оборот), строка ошибки загрузки. */
export type HistoryDay = "ok" | "empty" | "error";

const dayBefore = (date: string) => new Date(Date.parse(`${date}T12:00:00Z`) - 86400000).toISOString().slice(0, 10);

/** Какой день поставить в очередь следующим (или ничего). Чистая функция. */
export function historyDayToEnqueue(input: {
  days: Map<string, HistoryDay>;
  failedTimes: Map<string, number>;
  busy: boolean;
  /**
   * Дни, у которых есть успешная задача загрузки (`sales_sync_jobs.status = 'success'`).
   * Задана — день из `days` без неё не считается загруженным: строка дня есть, но чеков
   * (`sales_sync_receipts`, гостевые чеки) к ней нет, их надо догрузить. Так было с июнем —
   * 8 октября 2026: дни загрузили 13.10, задачи потом пропали, а догрузка видела «загружено».
   * Не задана — как раньше: достаточно строки дня.
   */
  syncedDays?: Set<string>;
}): string | null {
  if (input.busy) return null;
  // Строка с ошибкой загрузки — не загруженный день: её оставляет неудачный срез.
  const loaded = [...input.days].filter(([, state]) => state !== "error").map(([d]) => d).sort();
  if (!loaded.length) return null;
  // Самые ранние загруженные дни — последние догруженные: все пустые — история нулевая.
  const oldest = loaded.slice(0, STOP_AFTER_DAYS);
  if (oldest.length === STOP_AFTER_DAYS && oldest.every((d) => input.days.get(d) === "empty")) return null;
  let failedInRow = 0;
  for (let d = dayBefore(loaded.at(-1)!); d >= HISTORY_FROM; d = dayBefore(d)) {
    const state = input.days.get(d);
    if ((state === "ok" || state === "empty") && (!input.syncedDays || input.syncedDays.has(d))) {
      failedInRow = 0;
      continue;
    }
    if ((input.failedTimes.get(d) ?? 0) >= FAILED_TIMES) {
      if (++failedInRow >= STOP_AFTER_DAYS) return null;
      continue;
    }
    return d;
  }
  return null;
}
