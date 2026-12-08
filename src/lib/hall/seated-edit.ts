/**
 * «Изменить» у тех, кто уже сидит: число гостей, когда уйдут (позже или раньше), гости и
 * пожелания. Главный гость и остальное — команда `update`, список «с ним за столом» —
 * `crm_reservation_companions_set`. Начало и стол здесь не меняются (стол — «Пересадить»).
 * Форма хранит только то, что поменял человек: нетронутое всегда берётся из живого резерва,
 * поэтому чужая правка (или касса) не откатывается.
 */

import { contactValid, guestInput, type BookingGuest, type TimeOption } from "./booking.ts";
import { MAX_DURATION_MIN } from "./mini-card.ts";
import { formatClock, formatDuration, parseClock } from "./time.ts";

/** Гость в списке посадки: из базы (id и имя) или новый, ещё не заведённый. */
export type SeatedPerson =
  | { kind: "existing"; guest: { id: string; name: string } }
  | Extract<BookingGuest, { kind: "new" }>;

export type SeatedEditSource = {
  startMin: number;
  durationMin: number;
  partySize: number;
  /** Главный гость и те, кто с ним за столом. */
  guest: { id: string; name: string } | null;
  companions: { id: string; name: string }[];
  channel: string;
  wishes: string | null;
};

/**
 * Изменённое человеком; `endMin` — «Уйдут в», минуты рабочего дня. `guests` — весь список,
 * первый в нём главный; `adding` — тот, кого сейчас выбирают в поиске.
 */
export type SeatedChanges = { party?: number; endMin?: number; guests?: SeatedPerson[]; adding?: SeatedPerson; wishes?: string };

/** Короче база резерв не примет. */
const MIN_DURATION_MIN = 30;
const STEP_MIN = 30;

const live = (r: SeatedEditSource): SeatedPerson[] =>
  (r.guest ? [r.guest, ...r.companions] : []).map((g) => ({ kind: "existing", guest: g }));

/** Кто за столом по форме: список без повторов; нетронутый — из живого резерва. */
export function seatedPeople(r: SeatedEditSource, c: SeatedChanges): SeatedPerson[] {
  const seen = new Set<string>();
  return [...(c.guests ?? live(r)), ...(c.adding ? [c.adding] : [])].filter((p) => {
    if (p.kind !== "existing") return true;
    if (seen.has(p.guest.id)) return false;
    seen.add(p.guest.id);
    return true;
  });
}

/**
 * Что сохранить: вход команды `update` (только то, что отличается от живого резерва) и новый
 * список «с главным за столом» (`companions`; null — не менялся). `ok` — так сохранить можно.
 */
export function seatedEditInput(r: SeatedEditSource, c: SeatedChanges): {
  update: Record<string, unknown>;
  companions: ReturnType<typeof guestInput>[] | null;
  ok: boolean;
} {
  const update: Record<string, unknown> = {};
  if (c.party !== undefined && c.party !== r.partySize) update.partySize = c.party;
  if (c.endMin !== undefined && c.endMin - r.startMin !== r.durationMin) update.durationMin = c.endMin - r.startMin;
  if (c.wishes !== undefined) {
    const wishes = c.wishes.trim() || null;
    if (wishes !== (r.wishes?.trim() || null)) update.wishes = wishes;
  }
  const people = seatedPeople(r, c);
  const [main, ...rest] = people;
  const mainId = main?.kind === "existing" ? main.guest.id : null;
  if (main ? mainId !== (r.guest?.id ?? null) : r.guest !== null) update.guest = main ? guestInput(main) : null;
  // Что останется в базе после `update`: новый главный из списка уходит, без главного списка нет.
  const kept = main ? r.companions.filter((g) => g.id !== mainId).map((g) => g.id) : [];
  const same = rest.length === kept.length && rest.every((p, i) => p.kind === "existing" && p.guest.id === kept[i]);
  const named = people.every((p) => p.kind === "existing" || (p.name.trim() !== "" && contactValid(p.contactKind, p.contact)));
  return {
    update,
    companions: same ? null : rest.map(guestInput),
    ok: named && (main !== undefined || r.guest === null || r.channel === "walk_in"),
  };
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
