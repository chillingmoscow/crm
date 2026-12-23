/**
 * Подписи шапки страницы гостя, без React (проверяется `card.test.mts`).
 */
import { formatDateCell } from "../format/date.ts";

/** «5 июн 1990», без года — «5 июн». */
export function formatGuestBirthday(g: { day: number | null; month: number | null; year: number | null }): string {
  if (!g.day || !g.month) return "—";
  // Год не записан — високосный 2000-й, иначе 29 февраля стало бы 1 марта.
  const iso = `${g.year ?? 2000}-${String(g.month).padStart(2, "0")}-${String(g.day).padStart(2, "0")}`;
  return formatDateCell(iso, undefined, g.year ? {} : { now: new Date("2000-06-15T12:00:00") }) ?? "—";
}

/**
 * Сколько дней до ближайшего дня рождения от `today` (YYYY-MM-DD): 0 — сегодня.
 * 29 февраля в невисокосный год — 28 февраля. null — дня или месяца нет.
 */
export function daysUntilBirthday(
  day: number | null | undefined,
  month: number | null | undefined,
  today: string,
): number | null {
  if (!day || !month) return null;
  const [y, m, d] = today.split("-").map(Number);
  if (!y || !m || !d) return null;
  const base = Date.UTC(y, m - 1, d);
  const at = (year: number) => {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    const dd = month === 2 && day === 29 && !leap ? 28 : day;
    return Date.UTC(year, month - 1, dd);
  };
  let next = at(y);
  if (next < base) next = at(y + 1);
  return Math.round((next - base) / 86_400_000);
}

/** Бейдж о дне рождения: только если он в ближайшие 14 дней. */
export function birthdayBadge(days: number | null): string | null {
  if (days == null || days > 14) return null;
  if (days === 0) return "День рождения сегодня";
  if (days === 1) return "День рождения завтра";
  return `День рождения через ${days} ${plural(days, "день", "дня", "дней")}`;
}

export function plural(n: number, one: string, few: string, many: string) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

/** «С марта 2025» — месяц и год даты YYYY-MM-DD или ISO. */
export function sinceLabel(date: string): string | null {
  const t = new Date(date.length === 10 ? `${date}T12:00:00Z` : date);
  if (Number.isNaN(t.getTime())) return null;
  const month = t.toLocaleString("ru-RU", { month: "long", timeZone: "UTC" });
  const genitive: Record<string, string> = {
    январь: "января", февраль: "февраля", март: "марта", апрель: "апреля", май: "мая", июнь: "июня",
    июль: "июля", август: "августа", сентябрь: "сентября", октябрь: "октября", ноябрь: "ноября", декабрь: "декабря",
  };
  return `с ${genitive[month] ?? month} ${t.getUTCFullYear()}`;
}

/**
 * Источники гостя для строк «Источник» — по одной строке на источник и дату карточки в нём.
 * Страницы одного кластера Notion приходят с одной датой (датой первой страницы), поэтому
 * сворачиваются в одну строку; `pages` — сколько их. Порядок — как пришли.
 */
export function originGroups<S extends string>(
  origins: { source: S; createdAt: string | null }[],
): { source: S; createdAt: string | null; pages: number }[] {
  const out: { source: S; createdAt: string | null; pages: number }[] = [];
  for (const o of origins) {
    const same = out.find((g) => g.source === o.source && g.createdAt === o.createdAt);
    if (same) same.pages += 1;
    else out.push({ source: o.source, createdAt: o.createdAt, pages: 1 });
  }
  return out;
}
