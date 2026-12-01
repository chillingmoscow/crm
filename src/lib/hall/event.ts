import type { Channel } from "./types.ts";

/** Верх числа гостей у резерва на один стол (и посадки без резерва). */
export const MAX_PARTY_SINGLE = 60;
/** Верх числа гостей у мероприятия. Те же границы — в базе (миграция 481). */
export const MAX_PARTY_EVENT = 500;

/**
 * Мероприятие — резерв на 2+ стола; посадка без резерва мероприятием не бывает.
 * Признак выводится из текущих столов, как в базе (`private.crm_reservation_is_event`).
 */
export function isEvent(r: { channel: Channel; tableIds: readonly string[] }): boolean {
  return r.channel !== "walk_in" && r.tableIds.length >= 2;
}

/** «Условия» мероприятия: пометки-суммы (в счёт не уходят) и комментарий; кто и когда правил. */
export type EventTerms = {
  deposit: number | null;
  prepayment: number | null;
  note: string | null;
  changedBy: string | null;
  changedAt: string | null;
};
