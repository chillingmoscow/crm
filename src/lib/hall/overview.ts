import { displaySpans, reservationDisplaySpans, reservationStatus } from "./status.ts";
import type { HallReservation, HallTable } from "./types.ts";

/**
 * Обзор экрана «Зал»: показатели и загрузка по часам выбранного зала.
 * Занятость столов — по строкам базы (`busySpans`, `stints` из `crm_hall_day`):
 * сидят — с прихода (на новом столе после пересадки — с пересадки), засидевшиеся
 * держат стол до «сейчас», прежний стол — до пересадки. Отменённые и неявки стол
 * не занимают.
 */

export type HourBar = {
  /** Начало часа в минутах рабочего дня (01:00 ночи — 1500). */
  hourMin: number;
  /** Доля занятых столов в середине часа, 0..1. */
  share: number;
  phase: "past" | "now" | "ahead";
};

export type HallOverview = {
  /** Гостей за столами сейчас. */
  guestsNow: number;
  /** Столов, за которыми сидят. */
  busyTables: number;
  /** Столов в работе (не закрыты на сегодня и не в архиве). */
  liveTables: number;
  /** Доля занятых столов сейчас; нет столов — null. */
  loadNow: number | null;
  /** Пик загрузки по броням впереди (шаг 30 мин); броней нет — null. */
  peak: { atMin: number; share: number } | null;
  waiting: { count: number; guests: number; late: number };
  /** Брони дня без отмен и неявок — для другого дня, где «сейчас» не имеет смысла. */
  dayTotal: { count: number; guests: number };
  /** Броней дня на стол; нет столов — null. */
  turnover: number | null;
  /** Среднее время за столом, мин; броней нет — null. */
  avgSeatMin: number | null;
  bars: HourBar[];
};

const DEFAULT_FROM = 14 * 60; // как в прототипе: 14:00–03:00
const DEFAULT_TO = 27 * 60;
const LATE = new Set(["late", "late_red", "noshow_prompt"]);

export const isLiveTable = (t: HallTable) => !t.closedToday && !t.archived;

/** Столы выбранных залов (null — все залы) и брони, у которых хоть один стол в этих залах. */
export function hallScope<R extends HallReservation>(
  tables: HallTable[], rs: R[], hallIds: readonly string[] | null,
): { tables: HallTable[]; reservations: R[] } {
  if (!hallIds) return { tables, reservations: rs };
  const chosen = new Set(hallIds);
  const scoped = tables.filter((t) => chosen.has(t.hallId));
  const ids = new Set(scoped.map((t) => t.id));
  return { tables: scoped, reservations: rs.filter((r) => r.tableIds.some((id) => ids.has(id))) };
}

/**
 * Столы по залам для видов: выбран один зал или зал один — одна группа без
 * заголовка; несколько залов или «все залы» — по залу на группу (по порядку
 * залов), столы без известного зала — в конце, пустые группы не показываются.
 */
export function hallGroups(
  halls: { id: string; name: string }[], tables: HallTable[], hallIds: readonly string[] | null,
): { id: string; name: string | null; tables: HallTable[] }[] {
  if (hallIds?.length === 1 || halls.length < 2) return [{ id: "all", name: null, tables }];
  const known = new Set(halls.map((h) => h.id));
  const shown = hallIds ? halls.filter((h) => hallIds.includes(h.id)) : halls;
  return [
    ...shown.map((h) => ({ id: h.id, name: h.name as string | null, tables: tables.filter((t) => t.hallId === h.id) })),
    { id: "other", name: null, tables: tables.filter((t) => !known.has(t.hallId)) },
  ].filter((g) => g.tables.length > 0);
}

/**
 * Доля столов в работе, занятых в минуту atMin — для показа (`displaySpans`:
 * строки базы, засидевшиеся — до «сейчас», ушедшие засидевшиеся — до ухода).
 */
export function loadAt(tables: HallTable[], rs: HallReservation[], atMin: number, nowMin?: number): number {
  const live = tables.filter(isLiveTable);
  if (live.length === 0) return 0;
  let busy = 0;
  for (const t of live) {
    const taken = rs.some((r) => displaySpans(r, t.id, nowMin).some((b) => b.from <= atMin && atMin < b.to));
    if (taken) busy++;
  }
  return busy / live.length;
}

/**
 * Столы с открытым заказом Quick Resto (id стола → гостей на кассе; `tableOrders`): стол
 * не считается свободным сейчас, даже если по резервам свободен.
 */
export type CashierTables = ReadonlyMap<string, { guests: number }>;
const NO_CASHIER: CashierTables = new Map();

/**
 * Сколько столов зала занято сейчас (сидят или «Занят по кассе») из столов в работе — для
 * меню «Залы» и «Зал сейчас».
 */
export function hallOccupancy(
  tables: HallTable[], rs: HallReservation[], cashier: CashierTables = NO_CASHIER,
): { busy: number; total: number } {
  const live = tables.filter(isLiveTable);
  const seated = rs.filter((r) => r.state === "seated");
  const busy = live.filter((t) => cashier.has(t.id) || seated.some((r) => r.tableIds.includes(t.id))).length;
  return { busy, total: live.length };
}

/**
 * Часы графика: по умолчанию 14:00–03:00, шире — если брони или «сейчас»
 * выходят за эти границы; не дальше рабочего дня (dayStartHour … +24 ч).
 */
export function chartHours(rs: HallReservation[], nowMin: number, dayStartHour: number): number[] {
  const dayFrom = dayStartHour * 60;
  const dayTo = dayFrom + 1440;
  let from = DEFAULT_FROM;
  let to = DEFAULT_TO;
  const now = Number.isFinite(nowMin) ? nowMin : undefined;
  for (const span of rs.flatMap((r) => reservationDisplaySpans(r, now))) {
    from = Math.min(from, Math.floor(span.from / 60) * 60);
    to = Math.max(to, Math.ceil(span.to / 60) * 60);
  }
  if (nowMin >= dayFrom && nowMin < dayTo) {
    from = Math.min(from, Math.floor(nowMin / 60) * 60);
    to = Math.max(to, Math.floor(nowMin / 60) * 60 + 60);
  }
  from = Math.max(from, dayFrom);
  to = Math.min(to, dayTo);
  const hours: number[] = [];
  for (let h = from; h < to; h += 60) hours.push(h);
  return hours;
}

/**
 * `occupancy` — брони, чья занятость идёт в загрузку по часам (по умолчанию `rs`):
 * экран передаёт все брони дня, чтобы прежний стол брони, пересаженной в другой
 * зал, остался в загрузке этого зала до пересадки. `carryOver` — гости прошлых
 * дней, которые ещё сидят (сегодняшний экран). `cashier` — столы с открытым заказом
 * Quick Resto (сегодня): заняты сейчас; гости заказа на столе без сидящих по резерву — в
 * «В зале сейчас».
 */
export function hallOverview(
  tables: HallTable[], rs: HallReservation[], nowMin: number, dayStartHour: number,
  occupancy: HallReservation[] = rs, carryOver: HallReservation[] = [], cashier: CashierTables = NO_CASHIER,
): HallOverview {
  const live = tables.filter(isLiveTable);
  // «В зале сейчас» — и гости прошлого дня, чей стол не закрыли (`carryOver`): по базе
  // они за столом. Ожидание, оборачиваемость и время за столом — только брони дня.
  const seated = [...rs, ...carryOver].filter((r) => r.state === "seated");
  const { busy } = hallOccupancy(tables, [...rs, ...carryOver], cashier);
  // Гости по кассе — только там, где по резерву никто не сидит (иначе посчитали бы дважды).
  const cashierGuests = live
    .filter((t) => cashier.has(t.id) && !seated.some((r) => r.tableIds.includes(t.id)))
    .reduce((sum, t) => sum + (cashier.get(t.id)?.guests ?? 0), 0);
  const booked = rs.filter((r) => r.state === "booked");
  const counted = rs.filter((r) => r.state === "booked" || r.state === "seated" || r.state === "finished");

  const hours = chartHours(rs, nowMin, dayStartHour);
  const bars: HourBar[] = hours.map((h) => ({
    hourMin: h,
    share: loadAt(tables, [...occupancy, ...carryOver], h + 30, nowMin),
    phase: h + 60 <= nowMin ? "past" : h <= nowMin ? "now" : "ahead",
  }));

  // Пик — по броням впереди; если день уже прошёл — за весь день.
  let peak: HallOverview["peak"] = null;
  if (hours.length > 0) {
    const rangeFrom = hours[0];
    const rangeTo = hours[hours.length - 1] + 60;
    const ahead = Math.max(rangeFrom, Math.ceil(nowMin / 30) * 30);
    const start = ahead < rangeTo ? ahead : rangeFrom;
    for (let m = start; m < rangeTo; m += 30) {
      const share = loadAt(tables, [...occupancy, ...carryOver], m, nowMin);
      if (share > 0 && (!peak || share > peak.share)) peak = { atMin: m, share };
    }
  }

  const seatMinutes = counted.map((r) =>
    r.state === "finished" && r.finishedMin !== null && r.arrivedMin !== null
      ? Math.max(0, r.finishedMin - r.arrivedMin)
      : r.durationMin,
  );

  return {
    guestsNow: seated.reduce((sum, r) => sum + r.partySize, 0) + cashierGuests,
    busyTables: busy,
    liveTables: live.length,
    loadNow: live.length ? busy / live.length : null,
    peak,
    waiting: {
      count: booked.length,
      guests: booked.reduce((sum, r) => sum + r.partySize, 0),
      late: booked.filter((r) => LATE.has(reservationStatus(r, nowMin, false).status)).length,
    },
    dayTotal: { count: counted.length, guests: counted.reduce((sum, r) => sum + r.partySize, 0) },
    turnover: live.length ? counted.length / live.length : null,
    avgSeatMin: seatMinutes.length ? seatMinutes.reduce((a, b) => a + b, 0) / seatMinutes.length : null,
    bars,
  };
}
