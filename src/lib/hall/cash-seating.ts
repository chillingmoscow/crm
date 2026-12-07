import type { HallDayReservation } from "./map.ts";
import type { HallOpenOrder } from "./open-orders.ts";
import type { HallReservation } from "./types.ts";

/**
 * «Стол по кассе — обычная посадка» (дизайн 2026-12-03, §2). Пока никто ничего не менял, в базу
 * не пишется: посадка строится из открытых заказов и исчезает вместе с ними. Первое сохранение —
 * `crm_hall_cash_seat` (миграция 505).
 */
export type CashSeating = {
  tableId: string;
  /** Открытия заказов (ISO, как в базе) — ими посадка узнаёт свои чеки. */
  openedAt: string[];
  openedMin: number;
  total: number;
  /** С кассы; 0 — не указано. */
  guests: number;
  waiter: string | null;
};

export type CashRow = HallDayReservation & { cash: CashSeating };

export const CASH_ROW_PREFIX = "cash:";

export const isCashRow = (r: HallReservation): r is CashRow => r.id.startsWith(CASH_ROW_PREFIX);

/**
 * Посадки по кассе на сегодняшнем экране. `held` — столы, где ждут ответа «Это он?»;
 * `dayStartMin` — начало рабочего дня: заказ раньше него остался с прошлого дня.
 */
export function cashSeatings(
  orders: readonly HallOpenOrder[], rs: readonly HallReservation[], held: ReadonlySet<string>,
  isToday: boolean, dayStartMin: number,
): CashSeating[] {
  if (!isToday) return [];
  const taken = new Set(rs.filter((r) => r.state === "seated").flatMap((r) => r.tableIds));
  const out = new Map<string, CashSeating>();
  for (const o of [...orders].sort((a, b) => a.openedMin - b.openedMin)) {
    if (o.reservationId || o.openedMin < dayStartMin || taken.has(o.tableId) || held.has(o.tableId)) continue;
    const s = out.get(o.tableId);
    if (s) {
      s.openedAt.push(o.openedAt);
      s.total += o.total;
      s.guests += o.guests;
    } else {
      out.set(o.tableId, { tableId: o.tableId, openedAt: [o.openedAt], openedMin: o.openedMin, total: o.total, guests: o.guests, waiter: o.waiter });
    }
  }
  return [...out.values()];
}

/** «До скольки» по умолчанию: 3 часа от открытия, не позже следующего резерва стола, не меньше получаса. */
export function cashDurationMin(openedMin: number, nextStartMin: number | null): number {
  return Math.max(30, Math.min(180, nextStartMin === null ? 180 : nextStartMin - openedMin));
}

/**
 * Посадки по кассе строками дня — для карточек, «Списка» и таймлайна. В проверки занятости
 * (`dayOccupancy`) не входят: несохранённая посадка резерв на другое время не блокирует.
 */
export function cashRows(seatings: readonly CashSeating[], rs: readonly HallReservation[], nowMin = 0): CashRow[] {
  return seatings.map((s) => {
    const next = rs
      .filter((r) => r.state === "booked" && r.tableIds.includes(s.tableId) && r.startMin > s.openedMin)
      .reduce<number | null>((min, r) => (min === null || r.startMin < min ? r.startMin : min), null);
    return {
      id: `${CASH_ROW_PREFIX}${s.tableId}`, revision: 0, tableIds: [s.tableId], guestId: null, guest: null,
      startMin: s.openedMin,
      // «До скольки» у несохранённой посадки — предположение: «время вышло» она не показывает.
      durationMin: Math.max(cashDurationMin(s.openedMin, next), nowMin - s.openedMin + 60), partySize: s.guests,
      state: "seated", confirmed: true, arrivedMin: s.openedMin, finishedMin: null, channel: "walk_in",
      wishes: null, cars: [], deposit: null, eventTerms: null, hookah: null, rulesAck: false,
      needsPass: false, pass: null, wants: { console: null, vip: false }, cash: s,
    };
  });
}

/**
 * Чеки стола, не похожие на чеки сидящих за ним компаний («Это другие гости»). Компании без
 * записанного чека отдаётся самый ранний, открытый от «приход или начало − 30 мин».
 */
export function otherOrders(
  orders: readonly HallOpenOrder[], rs: readonly HallReservation[], tableId: string, dayStartMin: number,
): HallOpenOrder[] {
  const seated = rs.filter((r) => r.state === "seated" && !isCashRow(r) && r.tableIds.includes(tableId));
  if (seated.length === 0) return [];
  const rest = orders
    .filter((o) => o.tableId === tableId && !o.reservationId && o.openedMin >= dayStartMin)
    .sort((a, b) => a.openedMin - b.openedMin);
  for (const r of [...seated].sort((a, b) => (a.arrivedMin ?? a.startMin) - (b.arrivedMin ?? b.startMin))) {
    if (orders.some((o) => o.reservationId === r.id)) continue;
    const own = rest.findIndex((o) => o.openedMin >= Math.min(r.arrivedMin ?? r.startMin, r.startMin) - 30);
    if (own >= 0) rest.splice(own, 1);
  }
  return rest;
}

/** «Касса: 21 962 ₽». */
export function cashTotalText(total: number): string {
  return `Касса: ${new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 }).format(Math.round(total))} ₽`;
}
