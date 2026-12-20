import type { Channel } from "./types.ts";

/** Верх числа гостей у резерва на один стол (и посадки без резерва). */
export const MAX_PARTY_SINGLE = 60;
/** Верх числа гостей у мероприятия. Те же границы — в базе (миграция 482). */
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

/** Поля «Условий» в форме — как ввели. */
export type EventTermsDraft = { deposit: string; prepayment: string; note: string };

/** Верх суммы «Условий» — как в базе (миграция 482). */
const TERMS_MAX = 100_000_000;

/** «10 000» / «9000,50» → число; пусто — null; не сумма — undefined. */
function termsAmount(text: string): number | null | undefined {
  const s = text.replace(/[\s\u00a0₽]/g, "").replace(",", ".");
  if (!s) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return undefined;
  const n = Number(s);
  return n <= TERMS_MAX ? n : undefined;
}

/** «Условия» для команды `terms`: пустые поля — null; null целиком — неверная сумма. */
export function eventTermsInput(d: EventTermsDraft): { deposit: number | null; prepayment: number | null; note: string | null } | null {
  const deposit = termsAmount(d.deposit);
  const prepayment = termsAmount(d.prepayment);
  if (deposit === undefined || prepayment === undefined) return null;
  return { deposit, prepayment, note: d.note.trim() || null };
}

/**
 * «Условия» изменили с другого устройства, пока открыта правка: новая база —
 * живые значения; поля, которые хостес не трогала, берутся из них, введённое — её.
 */
export function rebaseTerms(
  base: EventTermsDraft, mine: EventTermsDraft, live: EventTermsDraft,
): { base: EventTermsDraft; mine: EventTermsDraft } {
  const pick = (k: keyof EventTermsDraft) => (mine[k] === base[k] ? live[k] : mine[k]);
  return { base: live, mine: { deposit: pick("deposit"), prepayment: pick("prepayment"), note: pick("note") } };
}
