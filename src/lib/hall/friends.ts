import type { HallDayReservation } from "./map.ts";
import type { HallTable } from "./types.ts";

/** Знакомый гостя, который сейчас сидит в зале: за какими столами и сколько мест свободно. */
export type FriendInHall = {
  reservationId: string;
  name: string;
  tables: string[];
  /** Свободных мест до максимума столов (не меньше нуля). */
  free: number;
};

/**
 * Знакомые гостя за столами сейчас: брони «сидят» (с гостями прошлых дней — `occupancy`),
 * чей гость отмечен знакомым. Подсказка при полной посадке — к кому можно подсадить.
 * Сам гость и его же резерв не считаются. Сначала — где мест свободно больше.
 */
export function friendsInHall(
  friendIds: readonly string[],
  selfReservationId: string,
  occupancy: readonly HallDayReservation[],
  tables: readonly HallTable[],
): FriendInHall[] {
  if (friendIds.length === 0) return [];
  const ids = new Set(friendIds);
  return occupancy
    .filter((r) => r.state === "seated" && r.id !== selfReservationId && r.guest && ids.has(r.guest.id))
    .map((r) => {
      const own = r.tableIds.map((id) => tables.find((t) => t.id === id)).filter((t): t is HallTable => !!t);
      const max = own.reduce((n, t) => n + t.maxGuests, 0);
      return { reservationId: r.id, name: r.guest!.name, tables: own.map((t) => t.code), free: Math.max(0, max - r.partySize) };
    })
    .sort((a, b) => b.free - a.free);
}
