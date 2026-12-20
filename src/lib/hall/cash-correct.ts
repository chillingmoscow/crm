// Исправление резерва, который заполнила касса (миграция 504): что можно сделать и какое
// время предложить. Минуты — от начала календарного дня рабочей даты (`toDayMinutes`).

import { businessDayEndMin, formatClock, parseClock } from "./time.ts";
import type { HallReservation } from "./types.ts";

const STEP_MIN = 15;
const DAYS = 7;

/** «came» — «Гости приходили», «absent» — «Гости не приходили», null — исправлять нечего. */
export function cashCorrection(
  r: Pick<HallReservation, "state" | "cashResolved">, businessDate: string, today: string,
): "came" | "absent" | null {
  if (!r.cashResolved) return null;
  if ((Date.parse(today) - Date.parse(businessDate)) / 86_400_000 > DAYS) return null;
  return r.state === "no_show" ? "came" : r.state === "finished" ? "absent" : null;
}

/** Приход и уход по умолчанию — по резерву; выбор — весь рабочий день. */
export function correctionTimes(r: Pick<HallReservation, "startMin" | "durationMin">, dayStartHour: number) {
  const min = dayStartHour * 60;
  const max = businessDayEndMin(dayStartHour) - 1;
  const clamp = (m: number) => Math.min(max, Math.max(min, m));
  const arrived = clamp(r.startMin);
  const left = clamp(r.startMin + r.durationMin);
  const values = new Set([arrived, left]);
  for (let m = min; m <= max; m += STEP_MIN) values.add(m);
  return {
    arrived,
    left,
    options: [...values].sort((a, b) => a - b).map((m) => ({ value: m, label: formatClock(m) })),
    parse: (text: string) => {
      const m = parseClock(text, dayStartHour);
      return m !== null && m >= min && m <= max ? m : null;
    },
  };
}
