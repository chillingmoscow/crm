import { pluralRu } from "../format/plural.ts";

const WEEKDAYS = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
const MONTHS = [
  "января", "февраля", "марта", "апреля", "мая", "июня",
  "июля", "августа", "сентября", "октября", "ноября", "декабря",
];
const DAY_MS = 86_400_000;
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

function utc(date: string): number | null {
  const m = ISO.exec(date);
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(t) ? null : t;
}

/**
 * «Последний визит» гостя для разговора у стола: «пт, 21 ноября · 9 дней назад».
 * `date` и `today` — рабочие даты заведения (YYYY-MM-DD), разница — в днях
 * календаря, без часов браузера. Другой год — с годом: «пт, 21 ноября 2025 · …».
 * Ошибочная дата — null (строку не показываем).
 */
export function lastVisitText(date: string, today: string): string | null {
  const d = utc(date);
  const t = utc(today);
  if (d === null || t === null) return null;
  const at = new Date(d);
  const year = at.getUTCFullYear() === new Date(t).getUTCFullYear() ? "" : ` ${at.getUTCFullYear()}`;
  const day = `${WEEKDAYS[at.getUTCDay()]}, ${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]}${year}`;
  const n = Math.round((t - d) / DAY_MS);
  const ago =
    n <= 0 ? "сегодня" : n === 1 ? "вчера" : `${n} ${pluralRu(n, "день", "дня", "дней")} назад`;
  return `${day} · ${ago}`;
}
