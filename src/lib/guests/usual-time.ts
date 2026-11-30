/**
 * Частые часы гостя по резервам: «обычно пт–сб, 21:00–23:00».
 *
 * Вход — приходы за полгода из `crm_guest_visit_extras`: [день недели рабочей даты 1–7,
 * минуты от начала рабочего дня]. Дни — те, на которые приходится не меньше половины
 * визитов самого частого дня (и хотя бы два визита); часы — двухчасовое окно с шагом
 * 30 минут, в которое попало больше всего приходов. Меньше трёх визитов — привычки нет.
 */
export type Arrival = readonly [dow: number, minute: number];
export type UsualTime = { days: number[]; from: number; to: number };

const DAYS = ["пн", "вт", "ср", "чт", "пт", "сб", "вс"];
const WINDOW = 120;
const STEP = 30;
const MIN_VISITS = 3;

export function usualTime(arrivals: readonly Arrival[]): UsualTime | null {
  const list = arrivals.filter(([d, m]) => d >= 1 && d <= 7 && m >= 0 && m < 2880);
  if (list.length < MIN_VISITS) return null;
  const perDay = new Map<number, number>();
  for (const [d] of list) perDay.set(d, (perDay.get(d) ?? 0) + 1);
  const top = Math.max(...perDay.values());
  const days = [...perDay.entries()].filter(([, n]) => n >= Math.max(2, top / 2)).map(([d]) => d).sort((a, b) => a - b);
  // Часы — по визитам найденных дней (а если частых дней нет — по всем): редкий
  // будний визит не сдвигает «обычно пт–сб» в другое время.
  const pool = days.length ? list.filter(([d]) => days.includes(d)) : list;
  let best = { from: 0, n: -1 };
  for (let from = 0; from < 1440; from += STEP) {
    const n = pool.filter(([, m]) => m >= from && m < from + WINDOW).length;
    if (n > best.n) best = { from, n };
  }
  if (best.n < 2) return days.length ? { days, from: -1, to: -1 } : null;
  // Окно начинается с первого прихода в нём (с шагом 30 минут), а не раньше, чем пришёл хоть кто-то.
  const first = Math.min(...pool.filter(([, m]) => m >= best.from && m < best.from + WINDOW).map(([, m]) => m));
  const from = Math.floor(first / STEP) * STEP;
  return { days, from, to: from + WINDOW };
}

/** «пт–сб», «вт, пт», «пн–ср, сб»: подряд идущие дни — через тире. */
export function daysText(days: readonly number[]): string {
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    parts.push(j > i ? `${DAYS[sorted[i] - 1]}–${DAYS[sorted[j] - 1]}` : DAYS[sorted[i] - 1]);
    i = j;
  }
  return parts.join(", ");
}

/** Минуты от начала рабочего дня (`dayStartHour`) → «21:00» по часам заведения. */
export function clockAt(minute: number, dayStartHour: number): string {
  const m = (((dayStartHour * 60 + minute) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/**
 * «обычно пт–сб, 21:00–23:00»; без привычки — null. Дни — рабочие даты: приход в 00:30
 * в рабочий день «сб» — это ночь с субботы на воскресенье, поэтому окно, которое целиком
 * после полуночи, пишется «в ночь на вс, 00:30–02:30».
 */
export function usualTimeText(arrivals: readonly Arrival[], dayStartHour: number): string | null {
  const u = usualTime(arrivals);
  if (!u) return null;
  const afterMidnight = u.from >= 0 && dayStartHour * 60 + u.from >= 1440;
  const days = u.days.length
    ? afterMidnight
      ? `в ночь на ${daysText(u.days.map((d) => (d % 7) + 1))}`
      : daysText(u.days)
    : afterMidnight
      ? "ночью"
      : "";
  const parts = [days, u.from >= 0 ? `${clockAt(u.from, dayStartHour)}–${clockAt(u.to, dayStartHour)}` : ""];
  const text = parts.filter(Boolean).join(", ");
  return text ? `обычно ${text}` : null;
}
