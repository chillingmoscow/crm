import { countRu } from "../format/plural.ts";
import type { HallOpenOrder } from "./open-orders.ts";
import type { HallReservation } from "./types.ts";

/**
 * Посадки ведёт касса (дизайн 2026-12-07, миграция 512): база сама отмечает приход, сажает,
 * пересаживает и закрывает. Здесь — чистые правила экрана: откат («Это другие гости»,
 * «Это они же?») и подписи.
 */

/** Посадки, которые записала касса и никто не трогал, за этими столами: «Это они же?». */
export function cashWalkInsAt<R extends HallReservation>(rs: readonly R[], tableIds: readonly string[], excludeId?: string): R[] {
  return rs.filter((r) => r.id !== excludeId && r.state === "seated" && r.cash?.kind === "walk_in" && r.cash.untouched
    && r.tableIds.some((id) => tableIds.includes(id)));
}

/** Приход по резерву отметила касса — его можно вернуть в «Ждём» («Это другие гости»). */
export function isCashArrival(r: Pick<HallReservation, "state" | "cash">): boolean {
  return r.cash?.kind === "arrival" && (r.state === "seated" || r.state === "finished");
}

/**
 * Чеки стола, из которых можно отделить новую компанию: свои чеки этой компании и ничьи.
 * Пусто — отделять нечего (у компании один чек и ничьих нет).
 */
export function splittableOrders(
  orders: readonly HallOpenOrder[], r: Pick<HallReservation, "id" | "state">, tableId: string, dayStartMin: number,
): HallOpenOrder[] {
  if (r.state !== "seated") return [];
  const here = orders
    .filter((o) => o.tableId === tableId && o.openedMin >= dayStartMin && (!o.reservationId || o.reservationId === r.id))
    .sort((a, b) => a.openedMin - b.openedMin);
  return here.some((o) => !o.reservationId) || here.length >= 2 ? here : [];
}

/** Действия «Это другие гости» в меню стола и в карточке: `tableId: null` — вернуть резерв в «Ждём». */
export type OtherGuestsChoice = { key: string; tableId: string | null; label: string };

export function otherGuestsChoices(
  r: Pick<HallReservation, "id" | "state" | "cash">, tables: readonly { id: string; code: string }[],
  orders: readonly HallOpenOrder[], dayStartMin: number,
): OtherGuestsChoice[] {
  const arrival = isCashArrival(r);
  const name = arrival ? "Отделить часть чеков" : "Это другие гости";
  const split = tables
    .filter((t) => splittableOrders(orders, r, t.id, dayStartMin).length > 0)
    .map((t) => ({ key: t.id, tableId: t.id, label: tables.length > 1 ? `${name} (стол ${t.code})` : name }));
  return arrival ? [{ key: "arrival", tableId: null, label: "Это другие гости" }, ...split] : split;
}

/**
 * «21 962 ₽» — сколько открыто на кассе. Число чеков не показываем: у каждого гостя Quick Resto
 * свой счёт, а гостей видно по их числу (решение 08.12.2026).
 */
export function cashSumText(total: number): string {
  return `${new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 }).format(Math.round(total))} ₽`;
}

/** «5 гостей»; на кассе число не указали — «гостей не указано». */
export function partyText(r: Pick<HallReservation, "partySize" | "cash">): string {
  return r.cash?.guestsUnknown ? "гостей не указано" : countRu(r.partySize, "гость", "гостя", "гостей");
}

/**
 * «До скольки» отделённой компании: 3 часа от открытия чека, не позже следующего резерва и не
 * меньше получаса; у давно открытого чека — не в прошлом (до ближайших получаса, не дольше 15 ч).
 */
export function splitDurationMin(openedMin: number, nextStartMin: number | null, nowMin: number): number {
  const planned = Math.max(30, Math.min(180, nextStartMin === null ? 180 : nextStartMin - openedMin));
  return openedMin + planned > nowMin ? planned : Math.min(900, Math.ceil((nowMin + 30) / 30) * 30 - openedMin);
}
