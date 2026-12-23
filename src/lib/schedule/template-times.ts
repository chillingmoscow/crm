/**
 * Варианты шаблона смены по дням недели. Чистый модуль (без server-only),
 * чтобы его можно было импортировать и в UI, и в server action, и в node:test.
 *
 * Дни недели — ISO: 1=ПН … 7=ВС. Конец <= начала — смена заканчивается
 * на следующий день (как у самих смен). Пустой список вариантов — шаблон
 * работает каждый день со своими start_time/end_time.
 *
 * Тексты ошибок совпадают с проверками schedule_command (миграция 317).
 */
export type TemplateVariant = {
  days: number[];
  start_time: string;
  end_time: string;
};

export const MAX_TEMPLATE_VARIANTS = 7;

export const TEMPLATE_VARIANT_ERRORS = {
  tooMany: "В шаблоне может быть не больше 7 вариантов",
  noDays: "Укажите дни недели для каждого варианта шаблона",
  badDay: "Неверный день недели в варианте шаблона",
  duplicateDays: "Дни недели в вариантах шаблона не должны повторяться",
  badTime: "Неверное время в варианте шаблона",
} as const;

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

/** Время шаблона на день недели; null — в этот день шаблон не работает. */
export function templateTimesFor(
  t: { start_time: string; end_time: string; variants: TemplateVariant[] },
  isoWeekday: number,
): { start_time: string; end_time: string } | null {
  if (!t.variants || t.variants.length === 0)
    return { start_time: t.start_time, end_time: t.end_time };
  const v = t.variants.find((x) => x.days.includes(isoWeekday));
  return v ? { start_time: v.start_time, end_time: v.end_time } : null;
}

export const DAY_NAMES = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"] as const;

/** «Пн–Чт», «Пт, Сб», «Пн, Ср, Пт»: подряд идущие дни (от трёх) — через тире. */
export function daysText(days: number[]): string {
  const parts: string[] = [];
  for (let i = 0; i < days.length; ) {
    let end = i;
    while (end + 1 < days.length && days[end + 1] === days[end] + 1) end++;
    if (end - i >= 2) parts.push(`${DAY_NAMES[days[i] - 1]}–${DAY_NAMES[days[end] - 1]}`);
    else for (let k = i; k <= end; k++) parts.push(DAY_NAMES[days[k] - 1]);
    i = end + 1;
  }
  return parts.join(", ");
}

/** Неделя шаблона словами: «каждый день 13:00–01:00» или «Пн–Чт 13:00–01:00», «Пт, Сб 14:00–02:00». */
export function templateWeekSummary(
  t: { start_time: string; end_time: string; variants: TemplateVariant[] },
): string[] {
  const byTime = new Map<string, number[]>();
  for (let day = 1; day <= 7; day++) {
    const times = templateTimesFor(t, day);
    if (!times) continue;
    const text = `${times.start_time.slice(0, 5)}–${times.end_time.slice(0, 5)}`;
    byTime.set(text, [...(byTime.get(text) ?? []), day]);
  }
  return [...byTime].map(([time, days]) => `${days.length === 7 ? "каждый день" : daysText(days)} ${time}`);
}

/** Текст первой ошибки или null. */
export function validateVariants(v: TemplateVariant[]): string | null {
  if (v.length > MAX_TEMPLATE_VARIANTS) return TEMPLATE_VARIANT_ERRORS.tooMany;
  const seen = new Set<number>();
  for (const x of v) {
    if (!x.days || x.days.length === 0) return TEMPLATE_VARIANT_ERRORS.noDays;
    for (const d of x.days) {
      if (!Number.isInteger(d) || d < 1 || d > 7)
        return TEMPLATE_VARIANT_ERRORS.badDay;
      if (seen.has(d)) return TEMPLATE_VARIANT_ERRORS.duplicateDays;
      seen.add(d);
    }
    if (!TIME_RE.test(x.start_time) || !TIME_RE.test(x.end_time))
      return TEMPLATE_VARIANT_ERRORS.badTime;
  }
  return null;
}
