/**
 * «Изменить» у тех, кто уже сидит: число гостей, когда уйдут (позже или раньше), гость и
 * пожелания — команда `update`. Начало и стол здесь не меняются (стол — «Пересадить»).
 * Форма хранит только то, что поменял человек: нетронутое всегда берётся из живого резерва,
 * поэтому чужая правка (или касса) не откатывается.
 */

import { guestInput, type BookingGuest, type TimeOption } from "./booking.ts";
import { MAX_DURATION_MIN } from "./mini-card.ts";
import { formatClock, formatDuration, parseClock } from "./time.ts";

export type SeatedEditSource = {
  startMin: number;
  durationMin: number;
  partySize: number;
  guestId: string | null;
  wishes: string | null;
};

/** Изменённое человеком; `endMin` — «Уйдут в», минуты рабочего дня. */
export type SeatedChanges = { party?: number; endMin?: number; guest?: BookingGuest; wishes?: string };

/** Короче база резерв не примет. */
const MIN_DURATION_MIN = 30;
const STEP_MIN = 30;

/** Вход команды `update`: только то, что отличается от живого резерва. */
export function seatedEditInput(r: SeatedEditSource, c: SeatedChanges): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  if (c.party !== undefined && c.party !== r.partySize) input.partySize = c.party;
  if (c.endMin !== undefined && c.endMin - r.startMin !== r.durationMin) input.durationMin = c.endMin - r.startMin;
  if (c.guest && !(c.guest.kind === "existing" && c.guest.guest.id === r.guestId)) input.guest = guestInput(c.guest);
  if (c.wishes !== undefined) {
    const wishes = c.wishes.trim() || null;
    if (wishes !== (r.wishes?.trim() || null)) input.wishes = wishes;
  }
  return input;
}

/** «Уйдут в» подходит: ещё не прошло, не меньше получаса и не больше 15 часов от начала. */
function leaveAllowed(endMin: number, r: SeatedEditSource, nowMin: number): boolean {
  const duration = endMin - r.startMin;
  return endMin > nowMin && duration >= MIN_DURATION_MIN && duration <= MAX_DURATION_MIN;
}

const option = (endMin: number, startMin: number): TimeOption => ({
  value: endMin, label: formatClock(endMin), hint: formatDuration(endMin - startMin),
});

/** Варианты «Уйдут в» — каждые полчаса; нынешнее время ухода в списке всегда. */
export function leaveOptions(r: SeatedEditSource, nowMin: number): TimeOption[] {
  const out: TimeOption[] = [];
  const from = Math.ceil(Math.max(r.startMin + MIN_DURATION_MIN, nowMin + 1) / STEP_MIN) * STEP_MIN;
  for (let m = from; m - r.startMin <= MAX_DURATION_MIN; m += STEP_MIN) out.push(option(m, r.startMin));
  const current = r.startMin + r.durationMin;
  if (!out.some((o) => o.value === current)) {
    out.push(option(current, r.startMin));
    out.sort((a, b) => a.value - b.value);
  }
  return out;
}

/** Введённое руками время ухода; null — не разобрали или так нельзя. */
export function parseLeave(text: string, r: SeatedEditSource, nowMin: number, dayStartHour: number): number | null {
  const m = parseClock(text, dayStartHour);
  return m !== null && leaveAllowed(m, r, nowMin) ? m : null;
}
