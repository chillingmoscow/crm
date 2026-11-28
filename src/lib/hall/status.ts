import type {
  Channel, DisplayStatus, HallReservation, HallTable, StatusTone,
} from "./types.ts";

const SOON_MIN = 30; // за сколько минут до начала бронь «скоро придёт»
const LATE_MIN = 5; // опоздание: жёлтое
const LATE_RED_MIN = 15; // опоздание: красное
const NOSHOW_MIN = 30; // опоздание: спросить «не пришли?»
const ENDING_MIN = 15; // до конца столько — «заканчивают» (если дальше есть бронь)

function isActive(r: HallReservation): boolean {
  return r.state === "booked" || r.state === "seated";
}

export function reservationStatus(
  r: HallReservation, nowMin: number, hasNextOnTable: boolean,
): { status: DisplayStatus; minutes: number } {
  if (r.state === "seated") {
    const remaining = r.startMin + r.durationMin - nowMin;
    if (remaining <= 0) return { status: "over", minutes: Math.abs(remaining) };
    if (hasNextOnTable && remaining <= ENDING_MIN) return { status: "ending", minutes: remaining };
    return { status: "seated", minutes: remaining };
  }
  if (r.state !== "booked") return { status: "free", minutes: 0 };

  const late = nowMin - r.startMin;
  if (late >= NOSHOW_MIN) return { status: "noshow_prompt", minutes: late };
  if (late >= LATE_RED_MIN) return { status: "late_red", minutes: late };
  if (late >= LATE_MIN) return { status: "late", minutes: late };
  const until = -late; // минут до начала
  if (until <= 0) return { status: "due", minutes: late }; // время наступило, прошло < 5 мин
  if (until <= SOON_MIN) return { status: "soon", minutes: until };
  return { status: "free", minutes: until };
}

export function tableState(
  t: HallTable, rs: HallReservation[], nowMin: number,
): { status: DisplayStatus; current: HallReservation | null; next: HallReservation | null; freeUntilMin: number | null } {
  if (t.closedToday) return { status: "closed", current: null, next: null, freeUntilMin: null };
  const mine = rs.filter((r) => isActive(r) && r.tableIds.includes(t.id))
    .sort((a, b) => a.startMin - b.startMin);
  const current = mine.find((r) => r.state === "seated") ?? null;
  const next = mine.find((r) => r.state === "booked") ?? null;
  if (current) {
    return { status: reservationStatus(current, nowMin, next !== null).status, current, next, freeUntilMin: null };
  }
  if (next) {
    return { status: reservationStatus(next, nowMin, false).status, current: null, next, freeUntilMin: next.startMin };
  }
  return { status: "free", current: null, next: null, freeUntilMin: null };
}

export function statusTone(s: DisplayStatus): StatusTone {
  switch (s) {
    case "free": return "success";
    case "soon":
    case "due": return "info";
    case "late":
    case "ending": return "warning";
    case "late_red":
    case "noshow_prompt":
    case "over": return "danger";
    default: return "neutral"; // seated, closed
  }
}

export function statusLabel(s: DisplayStatus, minutes: number): string {
  switch (s) {
    case "free": return "Свободен";
    case "soon": return "Скоро придут";
    case "due": return "Ждём сейчас";
    case "late":
    case "late_red": return `Опаздывают ${minutes} мин`;
    case "noshow_prompt": return `Опаздывают ${minutes} мин · не пришли?`;
    case "seated": return "Сидят";
    case "ending": return "Заканчивают";
    case "over": return "Время вышло";
    case "closed": return "Не используется";
  }
}

/** Опоздание в минутах: 0 для walk-in и для раннего прихода. */
export function lateness(startMin: number, arrivedMin: number, channel: Channel): number {
  if (channel === "walk_in") return 0;
  return Math.max(0, arrivedMin - startMin);
}

/** Доля занятых столов (без закрытых) в момент atMin; многостольная бронь считается по каждому столу. */
export function occupancyAt(tables: HallTable[], rs: HallReservation[], atMin: number, nowMin: number): number {
  const open = tables.filter((t) => !t.closedToday);
  if (open.length === 0) return 0;
  let busy = 0;
  for (const t of open) {
    const taken = rs.some((r) => {
      if (!isActive(r) || !r.tableIds.includes(t.id)) return false;
      let end = r.startMin + r.durationMin;
      if (r.state === "seated") end = Math.max(end, nowMin); // засиделись — стол всё ещё занят
      return r.startMin <= atMin && atMin < end;
    });
    if (taken) busy++;
  }
  return busy / open.length;
}

export function fitsTable(
  t: HallTable, rs: HallReservation[],
  q: { startMin: number; durationMin: number; partySize: number; console?: boolean; vip?: boolean; nowMin?: number; excludeReservationId?: string },
): { ok: true; nextStartMin: number | null } | { ok: false; reason: "closed" | "small" | "busy" | "no_console" | "not_vip"; busyUntil?: number } {
  if (t.closedToday || t.archived) return { ok: false, reason: "closed" };
  if (q.partySize > t.maxGuests) return { ok: false, reason: "small" };
  if (q.console && !t.console) return { ok: false, reason: "no_console" };
  if (q.vip && !t.isVip) return { ok: false, reason: "not_vip" };

  const endMin = q.startMin + q.durationMin;
  const mine = rs.filter((r) => isActive(r) && r.tableIds.includes(t.id) && r.id !== q.excludeReservationId);
  // засидевшиеся (seated дольше срока) держат стол до текущего момента
  const busyEnd = (r: HallReservation) => {
    const end = r.startMin + r.durationMin;
    return r.state === "seated" && q.nowMin !== undefined ? Math.max(end, q.nowMin) : end;
  };
  const overlapping = mine.filter((r) => r.startMin < endMin && q.startMin < busyEnd(r));
  if (overlapping.length > 0) {
    return { ok: false, reason: "busy", busyUntil: Math.max(...overlapping.map(busyEnd)) };
  }
  const later = mine.filter((r) => r.startMin >= endMin).map((r) => r.startMin);
  return { ok: true, nextStartMin: later.length ? Math.min(...later) : null };
}
