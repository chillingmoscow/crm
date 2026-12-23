/**
 * «Первая смена» — отметка в графике и на станции, чтобы команда встретила
 * нового человека. Чистый модуль без React и Next.
 */
import { businessDate } from "../sales/time.ts";
import { addDays, dateInZone } from "./utils.ts";

/**
 * Сколько дней после трудоустройства человек ещё новый. Без этого условия
 * новичками стали бы старожилы: график в Sheerly короче их работы.
 */
export const NEWCOMER_DAYS = 30;

/** Опубликованная смена человека в заведении; `personId` — учётная запись. */
export type PublishedShift = { id: string; personId: string; startsAt: string };

/**
 * Кого вообще проверять: трудоустроены не раньше чем за месяц до сегодня.
 * Дата неизвестна — человека не отмечаем.
 */
export function newcomerIds(employment: Map<string, string | null>, today: string): string[] {
  const from = addDays(today, -NEWCOMER_DAYS);
  return [...employment].filter(([, date]) => date !== null && date >= from).map(([id]) => id);
}

/**
 * Первые смены сегодня и позже: раньше у человека не было ни одной
 * опубликованной смены в заведении, а трудоустроен он недавно.
 *
 * `shifts` — вся опубликованная история этих людей, включая смены, которые
 * они отработали подменными до приёма в штат.
 */
export function firstShiftIds({ shifts, employment, today, timezone }: {
  shifts: PublishedShift[];
  employment: Map<string, string | null>;
  /** Рабочая дата заведения. */
  today: string;
  timezone: string;
}): string[] {
  const newcomers = new Set(newcomerIds(employment, today));
  const first = new Map<string, PublishedShift>();
  for (const shift of shifts) {
    if (!newcomers.has(shift.personId)) continue;
    const known = first.get(shift.personId);
    if (!known || Date.parse(shift.startsAt) < Date.parse(known.startsAt)) first.set(shift.personId, shift);
  }
  return [...first.values()]
    .filter((shift) => {
      const date = dateInZone(shift.startsAt, timezone);
      return date >= today && employment.get(shift.personId)! >= addDays(date, -NEWCOMER_DAYS);
    })
    .map((shift) => shift.id);
}

/**
 * Подпись отметки. «Сегодня» — рабочий день заведения, как на главной и на
 * станции: в час ночи ещё идёт вчерашняя смена, а завтрашняя — не «сегодня».
 */
export function firstShiftLabel({ startsAt, now, timezone, dayStartHour }: {
  startsAt: string;
  now: Date;
  timezone: string;
  dayStartHour: number;
}): string {
  return dateInZone(startsAt, timezone) === businessDate(now, timezone, dayStartHour)
    ? "Сегодня первая смена"
    : "Первая смена";
}
