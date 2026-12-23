/**
 * Строка под приветствием главной: чем закончилась последняя смена. Чистые функции —
 * запрос рядом, в `closed-shift.ts`.
 */

import { formatMoney } from "../format/amount.ts";
import { formatDayMonth } from "../format/date.ts";
import { addDaysIso } from "./today.ts";

/** День продаж: рабочая дата, оборот (`null` — неизвестен) и закрыта ли смена. */
export type ShiftDay = { date: string; turnover: number | null; closed: boolean };

export type ClosedShift = { date: string; turnover: number; previous: number | null };

/** Старше недели — уже не новость, строку не показываем. */
export const CLOSED_SHIFT_MAX_AGE_DAYS = 7;

/**
 * Последняя закрытая смена с выручкой и тот же день недели неделю назад. День без выручки
 * (выходной) — не смена: ни показывать его, ни сравнивать с ним.
 */
export function lastClosedShift(days: readonly ShiftDay[], businessDay: string): ClosedShift | null {
  const from = addDaysIso(businessDay, -CLOSED_SHIFT_MAX_AGE_DAYS);
  const worked = new Map(
    days.flatMap((d) => (d.closed && d.turnover !== null && d.turnover > 0 ? [[d.date, d.turnover] as const] : [])),
  );
  const date = [...worked.keys()].filter((d) => d >= from && d <= businessDay).sort().at(-1);
  if (!date) return null;
  return { date, turnover: worked.get(date)!, previous: worked.get(addDaysIso(date, -7)) ?? null };
}

/** По дню недели, воскресенье — 0: «ниже прошлого воскресенья», «как в прошлое воскресенье», «за воскресенье». */
const LAST_WEEKDAY: readonly { than: string; same: string; on: string }[] = [
  { than: "прошлого воскресенья", same: "прошлое воскресенье", on: "воскресенье" },
  { than: "прошлого понедельника", same: "прошлый понедельник", on: "понедельник" },
  { than: "прошлого вторника", same: "прошлый вторник", on: "вторник" },
  { than: "прошлой среды", same: "прошлую среду", on: "среду" },
  { than: "прошлого четверга", same: "прошлый четверг", on: "четверг" },
  { than: "прошлой пятницы", same: "прошлую пятницу", on: "пятницу" },
  { than: "прошлой субботы", same: "прошлую субботу", on: "субботу" },
];

/**
 * «Смена закрыта, 115 245 ₽, на 18 % ниже прошлого воскресенья». `businessDay` — рабочий день,
 * который идёт сейчас: следующим утром это уже «Вчерашняя смена», чтобы не спутать с сегодняшней.
 * После полуночи дата в шапке (`calendarDay`) уже новая, а рабочий день прежний, и «вчера» читалось
 * бы неверно — смену называет день недели: «Смена за понедельник».
 */
export function closedShiftText(
  { date, turnover, previous }: ClosedShift,
  businessDay: string,
  calendarDay = businessDay,
): string {
  const weekday = LAST_WEEKDAY[new Date(`${date}T12:00:00Z`).getUTCDay()];
  const name =
    date === businessDay
      ? "Смена закрыта"
      : date === addDaysIso(businessDay, -1)
        ? calendarDay === businessDay ? "Вчерашняя смена закрыта" : `Смена за ${weekday.on} закрыта`
        : `Смена ${formatDayMonth(date, new Date(`${businessDay}T12:00:00Z`))} закрыта`;
  const parts = [name, formatMoney(turnover, "RUB", 0)];
  if (previous !== null && previous > 0) {
    const percent = Math.round((Math.abs(turnover - previous) / previous) * 100);
    parts.push(
      percent === 0
        ? `как в ${weekday.same}`
        : `на ${percent.toLocaleString("ru-RU")}\u00a0% ${turnover > previous ? "выше" : "ниже"} ${weekday.than}`,
    );
  }
  return parts.join(", ");
}
