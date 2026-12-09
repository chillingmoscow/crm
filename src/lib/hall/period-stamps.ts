/**
 * Что перечитывать в «Списке» за период. База отдаёт отметку каждой даты с резервами
 * (`crm_hall_period_stamps`): изменилась — дату перечитываем, нет — не трогаем. Дата, открытая
 * на экране, берётся из живого дня и ради неё период не читается; её отметка остаётся прежней,
 * поэтому после ухода с этой даты она перечитается. Чистый модуль.
 */
import type { HallDayReservation } from "./map.ts";
import type { HallPeriodData } from "./period-rows.ts";

/** Рабочая дата → отметка содержимого. Даты без резервов здесь нет. */
export type PeriodStamps = Record<string, string>;

/** Даты, по которым прочитанное разошлось с базой, по порядку. */
export function staleDates(read: PeriodStamps, now: PeriodStamps, liveDate: string): string[] {
  return [...new Set([...Object.keys(read), ...Object.keys(now)])]
    .filter((d) => d !== liveDate && read[d] !== now[d])
    .sort();
}

/** Отметки прочитанного после перечитывания дат `from`…`to`. */
export function readStamps(read: PeriodStamps, now: PeriodStamps, from: string, to: string): PeriodStamps {
  const outside = (d: string) => d < from || d > to;
  return Object.fromEntries([
    ...Object.entries(read).filter(([d]) => outside(d)),
    ...Object.entries(now).filter(([d]) => !outside(d)),
  ]);
}

/** Дату перечитать в любом случае: такой отметки база не отдаёт. */
export function forgetDate(read: PeriodStamps, date: string): PeriodStamps {
  return { ...read, [date]: "?" };
}

/** Подставить перечитанный кусок (`part.from`…`part.to`) в данные периода. */
export function mergePeriod(data: HallPeriodData, part: HallPeriodData): HallPeriodData {
  const days = [...data.days.filter((d) => d.date < part.from || d.date > part.to), ...part.days]
    .sort((a, b) => a.date.localeCompare(b.date));
  const tables = new Map([...data.tables, ...part.tables].map((t) => [t.id, t]));
  return { from: data.from, to: data.to, days, tables: [...tables.values()] };
}

/** Живой день — в данные периода: ушли с него — «Список» не откатывается к старой копии. */
export function periodWithDay(data: HallPeriodData, date: string, reservations: HallDayReservation[]): HallPeriodData {
  if (date < data.from || date > data.to) return data;
  const old = data.days.find((d) => d.date === date);
  if (old ? old.reservations === reservations : reservations.length === 0) return data;
  const part = { from: date, to: date, tables: [], days: reservations.length ? [{ date, reservations }] : [] };
  return mergePeriod(data, part);
}
