/**
 * Период «Списка» в «Резервах»: неделя, месяц или свой диапазон дат. Даты — рабочие даты
 * заведения (`YYYY-MM-DD`), как везде в «Резервах». Чистый модуль, без браузера.
 */

/** Больше база за один раз не отдаёт (`crm_hall_period`, миграция 496). */
export const MAX_PERIOD_DAYS = 62;

export type HallPeriod = { from: string; to: string };
export type PeriodKind = "day" | "week" | "month" | "custom";

const MONTH_GEN = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
const MONTH_NOM = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
const WEEKDAY_NOM = ["Воскресенье", "Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота"];

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const utc = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
const iso = (d: Date) => d.toISOString().slice(0, 10);
const plusDays = (date: string, n: number) => {
  const d = utc(date);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
};
const daysBetween = (from: string, to: string) => Math.round((utc(to).getTime() - utc(from).getTime()) / 86_400_000);
/** Первый и последний день месяца с этой датой. */
const monthBounds = (date: string): HallPeriod => {
  const d = utc(date);
  return {
    from: iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1))),
    to: iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0))),
  };
};

/** Неделя, пн–вс, с этой датой. */
export function weekPeriod(date: string): HallPeriod {
  const from = plusDays(date, -((utc(date).getUTCDay() + 6) % 7));
  return { from, to: plusDays(from, 6) };
}

/** Календарный месяц с этой датой: с 1-го и по последнее число. */
export function monthPeriod(date: string): HallPeriod {
  return monthBounds(date);
}

/** Все даты периода по порядку. */
export function periodDates(p: HallPeriod): string[] {
  return Array.from({ length: daysBetween(p.from, p.to) + 1 }, (_, i) => plusDays(p.from, i));
}

export const periodLength = (p: HallPeriod) => daysBetween(p.from, p.to) + 1;

/**
 * Период из двух дат (порядок не важен); null — даты неверные или период длиннее
 * `MAX_PERIOD_DAYS` (в адресе мог остаться чужой, длинный).
 */
export function normalizePeriod(a: string | null | undefined, b: string | null | undefined): HallPeriod | null {
  if (!a || !b || !DATE.test(a) || !DATE.test(b)) return null;
  const [from, to] = a <= b ? [a, b] : [b, a];
  if (Number.isNaN(utc(from).getTime()) || Number.isNaN(utc(to).getTime())) return null;
  return periodLength({ from, to }) > MAX_PERIOD_DAYS ? null : { from, to };
}

/** Какой это период: день, целая календарная неделя, целый месяц или свой диапазон. */
export function periodKind(p: HallPeriod): PeriodKind {
  if (p.from === p.to) return "day";
  const week = weekPeriod(p.from);
  if (week.from === p.from && week.to === p.to) return "week";
  const month = monthBounds(p.from);
  if (month.from === p.from && month.to === p.to) return "month";
  return "custom";
}

/**
 * Следующий (1) или предыдущий (-1) период: неделя — на неделю, месяц — на месяц,
 * свой диапазон — на столько же дней. Не длиннее `MAX_PERIOD_DAYS`.
 */
export function shiftPeriod(p: HallPeriod, dir: 1 | -1): HallPeriod {
  const kind = periodKind(p);
  if (kind === "month") {
    const d = utc(p.from);
    return monthBounds(iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + dir, 1))));
  }
  const step = periodLength(p) * dir;
  return { from: plusDays(p.from, step), to: plusDays(p.to, step) };
}

const dayMonth = (date: string) => `${utc(date).getUTCDate()} ${MONTH_GEN[utc(date).getUTCMonth()]}`;

/**
 * Подпись периода в шапке: «Декабрь 2026» (месяц), «30 ноября — 6 декабря», «1 — 7 декабря»;
 * год — только если период не в году `today`.
 */
export function periodTitle(p: HallPeriod, today: string): string {
  if (periodKind(p) === "month") {
    const d = utc(p.from);
    return `${MONTH_NOM[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  }
  const a = utc(p.from);
  const b = utc(p.to);
  const year = (d: Date) => (d.getUTCFullYear() === utc(today).getUTCFullYear() ? "" : ` ${d.getUTCFullYear()}`);
  const sameMonth = a.getUTCFullYear() === b.getUTCFullYear() && a.getUTCMonth() === b.getUTCMonth();
  if (sameMonth) return `${a.getUTCDate()} — ${dayMonth(p.to)}${year(b)}`;
  return `${dayMonth(p.from)}${a.getUTCFullYear() === b.getUTCFullYear() ? "" : year(a)} — ${dayMonth(p.to)}${year(b)}`;
}

/** Заголовок даты в списке за период: «Среда, 2 декабря»; сегодня и завтра подписаны. */
export function dateGroupTitle(date: string, today: string): string {
  const base = `${WEEKDAY_NOM[utc(date).getUTCDay()]}, ${dayMonth(date)}`;
  const diff = daysBetween(today, date);
  return diff === 0 ? `${base} · сегодня` : diff === 1 ? `${base} · завтра` : base;
}
