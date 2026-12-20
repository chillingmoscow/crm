/**
 * Блок «Резервы сегодня» главной станции: ближайшие резервы рабочего дня,
 * которые ещё ждём, и строка «ещё N … · сейчас сидят за N столами».
 * Чистый модуль без React и Next.
 */
import { countRu, pluralRu } from "../format/plural.ts";
import type { HallDay, HallDayReservation } from "../hall/map.ts";
import { reservationBadge } from "../hall/reservations.ts";
import { formatClock } from "../hall/time.ts";
import type { HallReservation, StatusTone } from "../hall/types.ts";

/** Опоздавших дольше этого на главной не показываем: их закрывают в «Резервах». */
export const OVERDUE_HIDE_MIN = 60;

/**
 * Резервы, которые ещё ждём (`booked`), по времени начала — опоздавшие (начало
 * уже прошло, но не больше `OVERDUE_HIDE_MIN` минут назад) тем самым первыми;
 * опоздавшие дольше не показываются и не считаются: иначе забытые неявки дня
 * вытеснили бы вечерних гостей. `limit` строк, остальные — счётчиком и временем
 * начала первого из них. `staleCount` — сколько таких скрытых опоздавших (на главной
 * честно говорим, что они есть). `seatedTables` — сколько разных столов сейчас занято сидящими.
 * `nowMin` — «сейчас» в минутах рабочего дня (`HallDay.nowMin`).
 */
export function pickUpcoming<R extends HallReservation>(
  reservations: R[],
  nowMin: number,
  limit = 5,
): { rows: R[]; restCount: number; restAfter: string | null; staleCount: number; seatedTables: number } {
  const booked = reservations.filter((r) => r.state === "booked");
  const fresh = (r: R) => r.startMin >= nowMin - OVERDUE_HIDE_MIN;
  const waiting = booked
    .filter(fresh)
    .sort((a, b) => a.startMin - b.startMin || a.id.localeCompare(b.id));
  const rows = waiting.slice(0, limit);
  const rest = waiting.slice(limit);
  const seated = new Set(reservations.filter((r) => r.state === "seated").flatMap((r) => r.tableIds));
  return {
    rows,
    restCount: rest.length,
    restAfter: rest.length ? formatClock(rest[0].startMin) : null,
    staleCount: booked.length - waiting.length,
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

/** Строка цифр над списком: «ждём / сидят / за день». */
export type ReservationsDayStats = {
  /** Ещё ждём (без опоздавших дольше часа — как в списке). */
  waiting: number;
  /** Сидят сейчас (резервов, вместе с гостями прошлых дней за незакрытыми столами). */
  seated: number;
  /** Резервов рабочего дня, кроме отменённых. */
  day: number;
};

export function reservationsDayStats(
  day: Pick<HallDay, "reservations" | "carryOver" | "nowMin">,
): ReservationsDayStats {
  const all = day.carryOver.length ? [...day.reservations, ...day.carryOver] : day.reservations;
  const waiting = all.filter((r) => r.state === "booked" && r.startMin >= day.nowMin - OVERDUE_HIDE_MIN).length;
  return {
    waiting,
    seated: all.filter((r) => r.state === "seated").length,
    day: day.reservations.filter((r) => r.state !== "cancelled").length,
  };
}

export type ReservationsBlockData = {
  businessDate: string;
  stats: ReservationsDayStats;
  rows: ReservationsBlockRow[];
  restCount: number;
  restAfter: string | null;
  /** Ждём дольше часа после начала — без отметки прихода; закрывают в «Резервах». */
  staleCount: number;
  seatedTables: number;
};

/**
 * Столы строки как в макете: номер — «Стол 1» / «Столы 2, 5», стол с именем-кодом
 * («VIP-1») — сам код, без «Стол».
 */
export function tablesText(codes: string[]): string {
  if (codes.length === 0) return "Без стола";
  if (codes.every((c) => /^\d+$/.test(c))) return codes.length > 1 ? `Столы ${codes.join(", ")}` : `Стол ${codes[0]}`;
  return codes.join(", ");
}

/** День «Зала» → данные блока (сериализуемые: уходят из серверного действия). */
export function reservationsBlockData(day: HallDay): ReservationsBlockData {
  // Гости прошлых дней, чей стол ещё не закрыли, тоже сидят сейчас.
  const all = day.carryOver.length ? [...day.reservations, ...day.carryOver] : day.reservations;
  const picked = pickUpcoming(all, day.nowMin);
  const tableCode = new Map(day.tables.map((t) => [t.id, t.code]));
  const rows = picked.rows.map((r): ReservationsBlockRow => {
    const codes = r.tableIds.map((id) => tableCode.get(id)).filter((c): c is string => !!c);
    const tables = tablesText(codes);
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
    stats: reservationsDayStats(day),
    rows,
    restCount: picked.restCount,
    restAfter: picked.restAfter,
    staleCount: picked.staleCount,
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

/** Пустой список: «нет вообще» — только если и скрытых опоздавших нет. */
export function reservationsEmptyText(d: Pick<ReservationsBlockData, "staleCount">): string {
  return d.staleCount > 0 ? "Ближайших резервов нет" : "Резервов на сегодня нет";
}

/** «3 не пришли — в «Резервах»»; null — скрытых опоздавших нет. */
export function staleText(staleCount: number): string | null {
  return staleCount > 0 ? `${staleCount.toLocaleString("ru-RU")} ${pluralRu(staleCount, "не пришёл", "не пришли", "не пришли")} — в «Резервах»` : null;
}
