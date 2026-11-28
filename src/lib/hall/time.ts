type LocalParts = { y: number; m: number; d: number; h: number; min: number };

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timezone: string): Intl.DateTimeFormat {
  let fmt = formatters.get(timezone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    });
    formatters.set(timezone, fmt);
  }
  return fmt;
}

function localParts(atIso: string, timezone: string): LocalParts {
  const fmt = formatterFor(timezone);
  const get: Record<string, number> = {};
  for (const p of fmt.formatToParts(new Date(atIso))) {
    if (p.type !== "literal") get[p.type] = Number(p.value);
  }
  return { y: get.year, m: get.month, d: get.day, h: get.hour % 24, min: get.minute };
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** Рабочая дата момента: до `dayStartHour` по местному времени — ещё предыдущий день. */
export function businessDate(atIso: string, timezone: string, dayStartHour: number): string {
  const p = localParts(atIso, timezone);
  const dayMs = Date.UTC(p.y, p.m - 1, p.d) - (p.h < dayStartHour ? 86_400_000 : 0);
  const dt = new Date(dayMs);
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

/** Минуты от полуночи рабочей даты; после полуночи > 1440. */
export function toDayMinutes(atIso: string, businessDateStr: string, timezone: string): number {
  const p = localParts(atIso, timezone);
  const [by, bm, bd] = businessDateStr.split("-").map(Number);
  const days = Math.round((Date.UTC(p.y, p.m - 1, p.d) - Date.UTC(by, bm - 1, bd)) / 86_400_000);
  return days * 1440 + p.h * 60 + p.min;
}

/** «2310», «23:10», «23.10» → 1390; часы < 6 считаются ночью: +1440. */
export function parseClock(input: string): number | null {
  const m = /^(\d{1,2})[:.]?(\d{2})$/.exec(input.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return (h < 6 ? h + 24 : h) * 60 + min;
}

/** «2,5» → 150, «2:15» → 135, «90» → 90, «10» → 600; допустимо 30..600 минут. */
export function parseDuration(input: string): number | null {
  const s = input.trim().replace(",", ".");
  let min: number;
  const hm = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (hm) {
    if (Number(hm[2]) > 59) return null;
    min = Number(hm[1]) * 60 + Number(hm[2]);
  } else if (/^\d+\.\d+$/.test(s)) {
    min = Math.round(Number(s) * 60);
  } else if (/^\d+$/.test(s)) {
    const n = Number(s);
    min = n <= 10 ? n * 60 : n; // до 10 — часы, больше — минуты
  } else {
    return null;
  }
  return min >= 30 && min <= 600 ? min : null;
}

export function formatClock(min: number): string {
  const t = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${pad(Math.floor(t / 60))}:${pad(t % 60)}`;
}

export function formatDuration(min: number): string {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  if (h && m) return `${h} ч ${m} мин`;
  if (h) return `${h} ч`;
  return `${m} мин`;
}
