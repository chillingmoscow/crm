// Период страницы «Статистика»: быстрые пресеты или свой диапазон месяцев.
// Один и тот же выбор фильтрует график, итоги и таблицу и задаёт набор
// месяцев для «Обновить отчёты». Месяцы — строки «YYYY-MM».

export type PeriodPreset = "all" | "year" | "prev-year" | "last-12" | "custom";
export type StatisticsPeriod = { preset: PeriodPreset; from: string; to: string };
/** Границы включительно; `null` — без границы. */
export type MonthRange = { from: string | null; to: string | null };

export const ALL_TIME: StatisticsPeriod = { preset: "all", from: "", to: "" };
/** Не больше месяцев за один запрос обновления: ≈ 3 отчёта Quick Resto на месяц. */
export const MAX_REFRESH_MONTHS = 36;
/** Очередь разбирает по одному отчёту за заход полосы — примерно раз в 12 минут. */
const MINUTES_PER_REPORT = 12;

export const presetLabels: Record<Exclude<PeriodPreset, "custom">, string> = {
  all: "Всё время",
  year: "Текущий год",
  "prev-year": "Прошлый год",
  "last-12": "Последние 12 месяцев",
};

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
export const isMonth = (value: string) => MONTH.test(value);

/** Месяц со сдвигом: addMonths("2026-11", -12) → "2025-11". */
export function addMonths(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
}

/** Месяцы от `from` до `to` включительно по возрастанию; пусто, если from > to. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) out.push(m);
  return out;
}

/** Границы периода. Свой диапазон с перепутанными концами переставляется. */
export function periodRange(period: StatisticsPeriod, currentMonth: string): MonthRange {
  switch (period.preset) {
    case "all":
      return { from: null, to: null };
    case "year":
      return { from: `${currentMonth.slice(0, 4)}-01`, to: `${currentMonth.slice(0, 4)}-12` };
    case "prev-year": {
      const y = Number(currentMonth.slice(0, 4)) - 1;
      return { from: `${y}-01`, to: `${y}-12` };
    }
    case "last-12":
      return { from: addMonths(currentMonth, -11), to: currentMonth };
    case "custom": {
      const from = isMonth(period.from) ? period.from : null;
      const to = isMonth(period.to) ? period.to : null;
      return from && to && from > to ? { from: to, to: from } : { from, to };
    }
  }
}

export const inRange = (month: string, range: MonthRange) =>
  (!range.from || month >= range.from) && (!range.to || month <= range.to);

/** Подпись периода для кнопки и имени файла: «Текущий год», «март 2024 – июнь 2025». */
export function periodLabel(
  period: StatisticsPeriod,
  currentMonth: string,
  label: (month: string) => string,
): string {
  if (period.preset !== "custom") return presetLabels[period.preset];
  const { from, to } = periodRange(period, currentMonth);
  if (from && to) return from === to ? label(from) : `${label(from)} – ${label(to)}`;
  if (from) return `с ${label(from)}`;
  if (to) return `по ${label(to)}`;
  return presetLabels.all;
}

/**
 * Месяцы, за которые можно запросить отчёты: период, обрезанный по текущий
 * месяц (будущих отчётов нет) и по самый ранний известный месяц. Для «Всё
 * время» нижняя граница — `earliest`. Возвращает по возрастанию.
 */
export function refreshMonths(
  range: MonthRange,
  currentMonth: string,
  earliest: string | null,
): string[] {
  const from = range.from ?? earliest;
  if (!from) return [];
  const to = !range.to || range.to > currentMonth ? currentMonth : range.to;
  return monthsBetween(from, to);
}

/** Сколько примерно ждать: отчётов в очереди — часы. */
export const reportsWaitHours = (months: number) =>
  Math.max(1, Math.ceil((months * 3 * MINUTES_PER_REPORT) / 60));

/** Короткая часть имени CSV: «2024-03_2025-06»; пусто, если период не ограничен. */
export function periodFileSuffix(period: StatisticsPeriod, currentMonth: string): string {
  const { from, to } = periodRange(period, currentMonth);
  if (from && to) return from === to ? from : `${from}_${to}`;
  if (from) return `с-${from}`;
  if (to) return `по-${to}`;
  return "";
}
