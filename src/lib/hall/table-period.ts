import type { ReservationState } from "./types.ts";

/**
 * Какой период бронь держит на столе — зеркало `private.crm_hall_table_bounds`
 * (421). Одно правило для базы и клиента; общие примеры —
 * `table-period.vectors.json` (их проверяют и `table-period.test.mts`, и
 * `supabase/tests/hall-reservations.sql`).
 *
 * Бронь — [начало, конец); сидят — [пришли, max(пришли, конец)); ушли — до
 * ухода, но не дольше брони; стол, взятый позже (`sinceMin`: пересадка или
 * правка), — не раньше `sinceMin`. Пустой период (`from === to`) стол не
 * занимает. Минуты рабочего дня.
 */
export type PeriodFacts = {
  state: ReservationState;
  startMin: number;
  durationMin: number;
  arrivedMin: number | null;
  finishedMin: number | null;
};

export function tableBounds(r: PeriodFacts, sinceMin: number | null): { from: number; to: number } {
  const end = r.startMin + r.durationMin;
  const arrived = r.arrivedMin ?? r.startMin;
  const lo = r.state === "seated" || r.state === "finished" ? arrived : r.startMin;
  const hi = r.state === "seated"
    ? Math.max(arrived, end)
    : r.state === "finished" ? Math.max(arrived, Math.min(end, r.finishedMin ?? end)) : end;
  const from = Math.max(lo, sinceMin ?? lo);
  return { from, to: Math.max(from, hi) };
}
