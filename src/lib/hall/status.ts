import { tableBounds } from "./table-period.ts";
import { formatDuration } from "./time.ts";
import type {
  DisplayStatus, HallReservation, HallTable, StatusTone,
} from "./types.ts";

const SOON_MIN = 30; // за сколько минут до начала бронь «скоро придёт»
const LATE_MIN = 5; // опоздание: жёлтое
const LATE_RED_MIN = 15; // опоздание больше обычного (метка всё ещё жёлтая)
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
): { status: DisplayStatus; current: HallReservation | null; seated: HallReservation[]; next: HallReservation | null; freeUntilMin: number | null } {
  if (t.closedToday) return { status: "closed", current: null, seated: [], next: null, freeUntilMin: null };
  const mine = rs.filter((r) => isActive(r) && r.tableIds.includes(t.id))
    .sort((a, b) => a.startMin - b.startMin);
  // За столом может сидеть несколько компаний (499) — по приходу; первая — в карточке.
  const seated = mine.filter((r) => r.state === "seated")
    .sort((a, b) => (a.arrivedMin ?? a.startMin) - (b.arrivedMin ?? b.startMin));
  const current = seated[0] ?? null;
  const next = mine.find((r) => r.state === "booked") ?? null;
  if (current) {
    return { status: reservationStatus(current, nowMin, next !== null).status, current, seated, next, freeUntilMin: null };
  }
  if (next) {
    return { status: reservationStatus(next, nowMin, false).status, current: null, seated, next, freeUntilMin: next.startMin };
  }
  return { status: "free", current: null, seated, next: null, freeUntilMin: null };
}

/** За столько минут до следующего резерва засидевшиеся гости уже мешают: стол нужен сейчас. */
export const OVER_URGENT_MIN = 15;

/**
 * Тон статуса. Красный — только когда нужно действие сейчас: «Не пришли?» ждёт решения, а у
 * засидевшихся стол нужен следующим гостям (`nextStartMin` — их время). Просто опоздание и
 * просто «Время вышло» — жёлтые: к вечеру таких столов много, и красный перестаёт звать.
 */
export function statusTone(s: DisplayStatus, wait?: { nextStartMin: number | null; nowMin: number }): StatusTone {
  switch (s) {
    case "free": return "success";
    case "soon":
    case "due": return "info";
    case "late":
    case "late_red":
    case "ending": return "warning";
    case "over":
      return wait && wait.nextStartMin !== null && wait.nextStartMin - wait.nowMin <= OVER_URGENT_MIN ? "danger" : "warning";
    case "noshow_prompt": return "danger";
    default: return "neutral"; // seated, closed
  }
}

/** После часа минуты уже ничего не решают, а длинный статус теснит название стола на карточке. */
const lateText = (minutes: number) => formatDuration(minutes < 60 ? minutes : Math.floor(minutes / 60) * 60);

export function statusLabel(s: DisplayStatus, minutes: number): string {
  switch (s) {
    case "free": return "Свободен";
    case "soon": return "Скоро придут";
    case "due": return "Ждём сейчас";
    case "late":
    case "late_red": return `Опаздывают ${lateText(minutes)}`;
    case "noshow_prompt": return `Не пришли? · ${lateText(minutes)}`;
    case "seated": return "Сидят";
    case "ending": return "Заканчивают";
    case "over": return "Время вышло";
    case "closed": return "Не используется";
  }
}

/**
 * Столько минут стол держат за гостем: такое опоздание не опоздание. Единственное
 * место порога на клиенте; зеркало — `private.crm_recorded_late` (432), общие
 * примеры — `lateness.vectors.json`. Статусы карточки («Опаздывают» с 5 минут)
 * от него не зависят.
 */
export const LATE_GRACE_MIN = 15;

/** «Пришли» спрашивает хостес, опоздали ли гости: опоздание больше 15 минут. */
export function lateNeedsChoice(rawMin: number): boolean {
  return rawMin > LATE_GRACE_MIN;
}

/**
 * Записанное опоздание: до 15 минут — 0; больше — только если хостес
 * подтвердила («Опоздали на N мин», `confirmed: true`). «Пришли вовремя,
 * отмечаю позже» (`false`) и отсутствие выбора (`null`) — 0.
 */
export function recordedLateness(rawMin: number, confirmed: boolean | null): number {
  return lateNeedsChoice(rawMin) && confirmed === true ? rawMin : 0;
}

/**
 * Отрезок занятости стола бронью. `overstay` — засиделись: стол занят до «сейчас»
 * включительно, конца нет. `current` — текущий стол брони; false — прежний стол,
 * отпущенный пересадкой (отрезок до момента пересадки, история).
 */
export type BusySpan = { reservationId: string; tableId: string; from: number; to: number; overstay: boolean; current: boolean };

/**
 * Когда бронь занимает стол — так же, как база (ограничение пересечений резервов):
 * по строкам `stints` из `crm_hall_day`, а без них — по тому же
 * правилу `tableBounds` (`table-period.ts`, зеркало `crm_hall_table_bounds`;
 * отмена и неявка стол не занимают). С `nowMin` текущий стол
 * сидящих занят и после конца брони — до «сейчас» включительно (`overstay`):
 * размещать туда нельзя, пока стол не закрыт.
 */
export function busySpans(r: HallReservation, tableId: string, nowMin?: number): BusySpan[] {
  let rows: { from: number; to: number; current: boolean; overstay: boolean }[];
  if (r.stints) {
    rows = r.stints.filter((s) => s.tableId === tableId)
      .map((s) => ({ from: s.fromMin, to: s.toMin, current: s.current, overstay: s.overstay === true }));
  } else {
    // Без строк базы — по тому же правилу, по которому база их пишет (`tableBounds`).
    if (!r.tableIds.includes(tableId) || r.state === "cancelled" || r.state === "no_show") return [];
    const b = tableBounds(r, null);
    rows = [{ from: b.from, to: b.to, current: true, overstay: false }];
  }
  return rows.map((row) => {
    const base = { reservationId: r.id, tableId, from: row.from, current: row.current };
    // Засиделись — по признаку базы (часы устройства могут отставать от её «сейчас»)
    // или, если зал не обновлялся, когда время брони вышло уже на экране.
    const seatedNow = r.state === "seated" && row.current && nowMin !== undefined;
    if (row.overstay || (seatedNow && row.to <= nowMin)) {
      return { ...base, to: nowMin === undefined ? row.to : Math.max(row.to, nowMin), overstay: true };
    }
    return { ...base, to: row.to, overstay: false };
  });
}

/**
 * Отрезки для показа (таймлайн, «Обзор»): как `busySpans`, но ушедшие
 * засидевшиеся — до фактического ухода. База держит стол за ушедшими не дольше
 * брони, и проверки столов идут по `busySpans`; а на экране хвост сверх брони
 * виден (штриховкой), чтобы разбор вечера не показывал стол свободным, пока
 * за ним сидели.
 */
export function displaySpans(r: HallReservation, tableId: string, nowMin?: number): BusySpan[] {
  const finished = r.state === "finished" ? r.finishedMin : null;
  return busySpans(r, tableId, nowMin).map((b) =>
    b.current && finished !== null && finished > b.to ? { ...b, to: finished } : b);
}

/** Вся показываемая занятость брони за день, по всем её столам (`displaySpans`). */
export function reservationDisplaySpans(r: HallReservation, nowMin?: number): BusySpan[] {
  return reservationTableIds(r).flatMap((id) => displaySpans(r, id, nowMin));
}

/** Столы, которые бронь занимала в этот день: строки базы (и прежние столы после пересадки) или текущие столы. */
export function reservationTableIds(r: HallReservation): string[] {
  return r.stints ? [...new Set(r.stints.map((s) => s.tableId))] : r.tableIds;
}

/** Пересекается ли занятость с промежутком [start, end): засидевшиеся держат и момент «сейчас». */
export function spanOverlaps(b: BusySpan, start: number, end: number): boolean {
  return b.from < end && (start < b.to || (b.overstay && start <= b.to));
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
  // Пустой период стол не занимает и ни с чем не пересекается (как диапазон в базе).
  if (q.durationMin <= 0) return { ok: true, nextStartMin: null };
  // Занятость — как в базе (`busySpans`): сидят с прихода, ушли до ухода, засидевшиеся до «сейчас».
  const spans = rs.filter((r) => r.id !== q.excludeReservationId).flatMap((r) => busySpans(r, t.id, q.nowMin));
  const overlapping = spans.filter((b) => spanOverlaps(b, q.startMin, endMin));
  if (overlapping.length > 0) {
    return { ok: false, reason: "busy", busyUntil: Math.max(...overlapping.map((b) => b.to)) };
  }
  const later = spans.filter((b) => b.from >= endMin).map((b) => b.from);
  return { ok: true, nextStartMin: later.length ? Math.min(...later) : null };
}
