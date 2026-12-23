import { formatDateCell } from "../format/date.ts";
import type { ReservationState } from "./types.ts";

/**
 * Пропуск на парковку (миграция 445). За `PASS_LEAD_MIN` минут до резерва, в котором
 * записан автомобиль, карточка стола и мини-карточка резерва напоминают «Заказать
 * пропуск · А123ВС77»; хостес отмечает «Пропуск заказан». После «Пришли» напоминание
 * пропадает. В счёт — только машины самого резерва: машины из карточки гостя нет —
 * гость может приехать на чужой машине, на такси или пешком (как и в 442).
 */

/** За столько минут до начала резерва появляется напоминание о пропуске. */
export const PASS_LEAD_MIN = 10;

export type PassMark = { orderedAt: string; by: string };

type PassSubject = {
  state: ReservationState;
  startMin: number;
  /** В резерве записан автомобиль (база отдаёт и без права на подробности). */
  needsPass: boolean;
  pass: PassMark | null;
};

/**
 * Показать напоминание о пропуске: сегодня, гости ещё не пришли, машины есть и
 * до начала не больше `PASS_LEAD_MIN` минут (или уже опаздывают). Отметку,
 * поставленную раньше, видно и до этого окна — пока гости не пришли.
 */
export function showPassReminder(r: PassSubject, nowMin: number, isToday: boolean): boolean {
  if (!isToday || r.state !== "booked" || !r.needsPass) return false;
  return r.pass !== null || nowMin >= r.startMin - PASS_LEAD_MIN;
}

/** Номера для пропуска — только машины резерва. Без права на подробности — пусто. */
export function passPlates(r: { cars: string[] }): string[] {
  return r.cars;
}

/** «Заказать пропуск · А123ВС77» / «Пропуск заказан · А123ВС77»; номеров не видно — без них. */
export function passText(plates: string[], ordered: boolean): string {
  const head = ordered ? "Пропуск заказан" : "Заказать пропуск";
  return plates.length ? `${head} · ${plates.join(", ")}` : head;
}

/**
 * Кто и когда отметил «Пропуск заказан»: «Аня · 21:40», а не сегодня (по часам
 * заведения) — с датой: «Аня · 29 ноя, 21:40».
 */
export function passStamp(mark: PassMark, now: Date, timezone: string): string {
  const fmt = (d: Date, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("ru-RU", { timeZone: timezone, ...o }).format(d);
  const at = new Date(mark.orderedAt);
  const day = (d: Date) => fmt(d, { year: "numeric", month: "2-digit", day: "2-digit" });
  const time = fmt(at, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const when = day(at) === day(now) ? time : `${formatDateCell(at, timezone, { now })}, ${time}`;
  return [mark.by, when].filter(Boolean).join(" · ");
}
