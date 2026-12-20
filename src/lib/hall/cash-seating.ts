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

/** Сидят за этими столами и не занимают других: такую посадку можно забрать целиком. */
function inside(r: HallReservation, tableIds: readonly string[]): boolean {
  return r.state === "seated" && r.tableIds.length > 0 && r.tableIds.every((id) => tableIds.includes(id));
}

/** Безымянную посадку берём сами, только если гости сели незадолго до резерва (минуты). */
const OWN_EARLY_MIN = 60;

/**
 * «Пришли»: посадки кассы за столами резерва, которые объединяются сами, без вопроса. С тем же
 * гостем — всегда, правил их человек или нет: указал гостя в посадке и нажал «Пришли» — это один
 * человек, а не два. Без гостя — только одна и начатая не раньше чем за час до резерва: давно
 * сидящая может быть прежней компанией, о ней спрашивает «Это они же?».
 */
export function ownWalkInsAt<R extends HallReservation>(
  rs: readonly R[], booking: Pick<HallReservation, "id" | "guestId" | "startMin">, tableIds: readonly string[],
): R[] {
  const here = rs.filter((r) => r.id !== booking.id && r.cash?.kind === "walk_in" && inside(r, tableIds));
  const same = here.filter((r) => r.guestId !== null && r.guestId === booking.guestId);
  const nobody = here.filter((r) => r.guestId === null
    && (r.arrivedMin ?? r.startMin) >= booking.startMin - OWN_EARLY_MIN);
  return nobody.length === 1 ? [...same, ...nobody] : same;
}

/**
 * «Объединить» у задвоенных записей одного стола: посадка без резерва входит в резерв (две
 * посадки — в ту, из меню которой объединяют). Два резерва не объединяются.
 */
export function mergeChoices<R extends HallReservation>(r: R, rs: readonly R[]): { keep: R; absorbed: R }[] {
  if (r.state !== "seated") return [];
  return rs.flatMap((other) => {
    if (other.id === r.id || other.state !== "seated") return [];
    const [keep, absorbed] = r.channel === "walk_in" && other.channel !== "walk_in" ? [other, r] : [r, other];
    return absorbed.channel === "walk_in" && inside(absorbed, keep.tableIds) ? [{ keep, absorbed }] : [];
  });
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

/** «2 чека, 21 962 ₽». */
export function checksText(count: number, total: number): string {
  const money = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 }).format(Math.round(total));
  return `${countRu(count, "чек", "чека", "чеков")}, ${money} ₽`;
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
