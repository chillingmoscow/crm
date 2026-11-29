import type { ReservationState } from "./types.ts";

/**
 * Пропуск на парковку для машин гостя (миграция 437). За `PASS_LEAD_MIN` минут до
 * резерва, у которого есть машины (номера у резерва или в карточке гостя), карточка
 * стола и мини-карточка резерва напоминают «Заказать пропуск: А123ВС77»; хостес
 * отмечает «Пропуск заказан». После «Пришли» напоминание пропадает.
 */

/** За столько минут до начала резерва появляется напоминание о пропуске. */
export const PASS_LEAD_MIN = 10;

export type PassMark = { orderedAt: string; by: string };

type PassSubject = {
  state: ReservationState;
  startMin: number;
  /** У резерва или гостя есть машины (база отдаёт и без права на подробности). */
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

/** Номера для пропуска: машины резерва, нет — машины гостя. Без права на подробности — пусто. */
export function passPlates(r: { cars: string[]; guest: { cars: string[] } | null }): string[] {
  return r.cars.length ? r.cars : r.guest?.cars ?? [];
}

/** «Заказать пропуск: А123ВС77» / «Пропуск заказан: А123ВС77»; номеров не видно — без них. */
export function passText(plates: string[], ordered: boolean): string {
  const head = ordered ? "Пропуск заказан" : "Заказать пропуск";
  return plates.length ? `${head}: ${plates.join(", ")}` : head;
}
