import type { HallDayReservation } from "./map.ts";
import type { HallTable } from "./types.ts";

/** Знакомый гостя, который сейчас сидит в зале: за какими столами и сколько мест свободно. */
export type FriendInHall = {
  reservationId: string;
  name: string;
  /** Фото знакомого (с правом на базу гостей) — аватар в чипе. */
  photoUrl: string | null;
  /** Номера столов («VIP-1») и их id — для шага «Стол» нового резерва. */
  tables: string[];
  tableIds: string[];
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
      return {
        reservationId: r.id,
        name: r.guest!.name,
        photoUrl: r.guest!.photoUrl ?? null,
        tables: own.map((t) => t.code),
        tableIds: own.map((t) => t.id),
        free: Math.max(0, max - r.partySize),
      };
    })
    .sort((a, b) => b.free - a.free);
}

/** «Анна Белова · стол VIP-1 · свободно 2 места» / «… · мест нет». */
export function friendLine(f: FriendInHall): string {
  const tables = `${f.tables.length > 1 ? "столы" : "стол"} ${f.tables.join(", ")}`;
  const n = f.free;
  const free = n === 0 ? "мест нет" : `свободно ${n} ${n % 10 === 1 && n % 100 !== 11 ? "место" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? "места" : "мест"}`;
  return `${f.name} · ${tables} · ${free}`;
}

/** Свободных мест словами: «2 места», «нет мест». */
export function seatsText(n: number): string {
  if (n <= 0) return "нет мест";
  const w = n % 10 === 1 && n % 100 !== 11 ? "место" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? "места" : "мест";
  return `${n} ${w}`;
}

/** Короткая строка чипа: «Анна · VIP-1 · 2 места». */
export function friendChipText(f: FriendInHall): string {
  return `${f.name.split(/\s+/)[0]} · ${f.tables.join(", ")} · ${seatsText(f.free)}`;
}
