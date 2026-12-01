import { countRu } from "../format/plural.ts";
import { addMonths, monthCells, monthOf, monthTitle } from "./booking.ts";
import type { HallCalendarMode } from "./view-prefs.ts";

/**
 * Вид «Неделя / Месяц» в «Резервах»: сетка дней, в дне — число резервов и гостей
 * и первые резервы. Данные — `crm_hall_range` (миграция 482): только дни с
 * резервами; считаются как точки календаря брони (не посадка без резерва, «ждём»,
 * «сидят», «ушли»).
 */
export type HallRangeDay = {
  date: string;
  count: number;
  guests: number;
  /** Сколько из резервов — мероприятия (резерв на 2+ стола). */
  events: number;
  /** Первые три резерва дня по началу: «19:30», имя гостя (null — без гостя), мероприятие ли. */
  first: { time: string; name: string | null; event: boolean }[];
};

const MONTH_GEN = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];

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
/** Понедельник недели с этой датой. */
const monday = (date: string) => plusDays(date, -((utc(date).getUTCDay() + 6) % 7));

/**
 * Период на экране: неделя — пн–вс с этой датой; месяц — сетка месяца (`monthCells`),
 * от понедельника первой недели до воскресенья последней (до 42 дней — столько
 * принимает база).
 */
export function calendarRange(mode: HallCalendarMode, date: string): { from: string; to: string } {
  if (mode === "week") {
    const from = monday(date);
    return { from, to: plusDays(from, 6) };
  }
  const month = monthOf(date);
  const cells = monthCells(month);
  const from = plusDays(`${month}-01`, -cells.filter((c) => c === null).length);
  const last = cells[cells.length - 1]!.date;
  return { from, to: plusDays(last, (7 - utc(last).getUTCDay()) % 7) };
}

/** Все даты периода по порядку. */
export function calendarDays(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = plusDays(d, 1)) out.push(d);
  return out;
}

/** Стрелки шапки: неделя — на 7 дней, месяц — на первое число соседнего месяца. */
export function shiftAnchor(mode: HallCalendarMode, date: string, dir: 1 | -1): string {
  return mode === "week" ? plusDays(date, 7 * dir) : `${addMonths(monthOf(date), dir)}-01`;
}

/** Подпись периода в шапке: «30 ноября – 6 декабря», «7–13 декабря», «Декабрь 2026». */
export function calendarTitle(mode: HallCalendarMode, date: string): string {
  if (mode === "month") return monthTitle(monthOf(date));
  const { from, to } = calendarRange("week", date);
  const [a, b] = [utc(from), utc(to)];
  if (a.getUTCMonth() === b.getUTCMonth()) return `${a.getUTCDate()}–${b.getUTCDate()} ${MONTH_GEN[b.getUTCMonth()]}`;
  return `${a.getUTCDate()} ${MONTH_GEN[a.getUTCMonth()]} – ${b.getUTCDate()} ${MONTH_GEN[b.getUTCMonth()]}`;
}

/** «5 резервов · 23 гостя». */
export function dayLoadText(d: HallRangeDay): string {
  return `${countRu(d.count, "резерв", "резерва", "резервов")} · ${countRu(d.guests, "гость", "гостя", "гостей")}`;
}

/** Сколько резервов дня не поместилось в первые строки («ещё N»). */
export function moreCount(d: HallRangeDay): number {
  return Math.max(0, d.count - d.first.length);
}

/** Дни периода по дате. */
export function rangeByDate(days: readonly HallRangeDay[]): Map<string, HallRangeDay> {
  return new Map(days.map((d) => [d.date, d]));
}
