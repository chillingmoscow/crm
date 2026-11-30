/**
 * Блок «Резервы сегодня» главной станции: ближайшие резервы рабочего дня,
 * которые ещё ждём, и строка «ещё N … · сейчас сидят за N столами».
 * Чистый модуль без React и Next.
 */
import { countRu } from "../format/plural.ts";
import type { HallDay, HallDayReservation } from "../hall/map.ts";
import { reservationBadge } from "../hall/reservations.ts";
import { formatClock } from "../hall/time.ts";
import type { HallReservation, StatusTone } from "../hall/types.ts";

/**
 * Резервы, которые ещё ждём (`booked`), по времени начала — опоздавшие (начало
 * уже прошло) тем самым первыми; `limit` строк, остальные — счётчиком и временем
 * начала первого из них. `seatedTables` — сколько разных столов сейчас занято сидящими.
 */
export function pickUpcoming<R extends HallReservation>(
  reservations: R[],
  limit = 5,
): { rows: R[]; restCount: number; restAfter: string | null; seatedTables: number } {
  const waiting = reservations
    .filter((r) => r.state === "booked")
    .sort((a, b) => a.startMin - b.startMin || a.id.localeCompare(b.id));
  const rows = waiting.slice(0, limit);
  const rest = waiting.slice(limit);
  const seated = new Set(reservations.filter((r) => r.state === "seated").flatMap((r) => r.tableIds));
  return {
    rows,
    restCount: rest.length,
    restAfter: rest.length ? formatClock(rest[0].startMin) : null,
    seatedTables: seated.size,
  };
}

const money = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });

/** Пометки строки — те же, что на карточке стола: день рождения, депозит, пожелания. */
export function reservationMarks(r: Pick<HallDayReservation, "guest" | "deposit" | "wishes">): string[] {
  const marks: string[] = [];
  if (r.guest?.flags.birthdayToday) marks.push("день рождения");
  if (r.deposit && r.deposit.final > 0) marks.push(`депозит ${money.format(r.deposit.final)} ₽`);
  const wishes = r.wishes?.trim();
  if (wishes) marks.push(wishes);
  return marks;
}

export type ReservationsBlockRow = {
  id: string;
  time: string;
  /** «Марина Ковалёва · 3 гостя». */
  title: string;
  /** «Стол 1 · день рождения». */
  detail: string;
  badge: { label: string; tone: StatusTone };
};

export type ReservationsBlockData = {
  businessDate: string;
  rows: ReservationsBlockRow[];
  restCount: number;
  restAfter: string | null;
  seatedTables: number;
};

/** День «Зала» → данные блока (сериализуемые: уходят из серверного действия). */
export function reservationsBlockData(day: HallDay): ReservationsBlockData {
  // Гости прошлых дней, чей стол ещё не закрыли, тоже сидят сейчас.
  const all = day.carryOver.length ? [...day.reservations, ...day.carryOver] : day.reservations;
  const picked = pickUpcoming(all);
  const tableCode = new Map(day.tables.map((t) => [t.id, t.code]));
  const rows = picked.rows.map((r): ReservationsBlockRow => {
    const codes = r.tableIds.map((id) => tableCode.get(id)).filter((c): c is string => !!c);
    const tables = codes.length === 0 ? "Без стола" : codes.length > 1 ? `Столы ${codes.join(", ")}` : `Стол ${codes[0]}`;
    return {
      id: r.id,
      time: formatClock(r.startMin),
      title: `${r.guest?.name ?? "Без имени"} · ${countRu(r.partySize, "гость", "гостя", "гостей")}`,
      detail: [tables, ...reservationMarks(r)].join(" · "),
      badge: reservationBadge(r, day.reservations, day.nowMin, true),
    };
  });
  return {
    businessDate: day.businessDate,
    rows,
    restCount: picked.restCount,
    restAfter: picked.restAfter,
    seatedTables: picked.seatedTables,
  };
}

/** «Ещё 3 резерва после 22:00 · сейчас сидят за 6 столами»; null — сказать нечего. */
export function reservationsFooter(d: Pick<ReservationsBlockData, "restCount" | "restAfter" | "seatedTables">): string | null {
  const parts: string[] = [];
  if (d.restCount > 0 && d.restAfter)
    parts.push(`Ещё ${countRu(d.restCount, "резерв", "резерва", "резервов")} после ${d.restAfter}`);
  if (d.seatedTables > 0)
    parts.push(`сейчас сидят за ${d.seatedTables.toLocaleString("ru-RU")} ${d.seatedTables % 10 === 1 && d.seatedTables % 100 !== 11 ? "столом" : "столами"}`);
  if (!parts.length) return null;
  const text = parts.join(" · ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
