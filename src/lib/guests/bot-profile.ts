import { calendarDateInZone } from "../format/zoned-day.ts";

/**
 * Предпочтения гостя из Telegram-бота (`crm_guest_bot_profile`, миграция 522) — блок «Из бота»
 * во вкладке «Предпочтения». База отдаёт снимок бота как есть, только с правом на подробности
 * гостя; без права или без снимка — `null`. Разбор терпит кривые поля: отбрасывает их, а не
 * падает (бот может прислать новое или пустое).
 *
 * Даты — календарные дни (`YYYY-MM-DD`) в поясе заведения: рабочий день здесь не нужен, а
 * пояс (`tz`, правило `crm_hall_clock`) отдаёт база, чтобы экран не зависел от пояса браузера.
 * Пояса нет или Intl его не знает — Москва.
 */
export type GuestBotTaste = {
  /** Крепость 1–10; null — не указана. */
  strength: number | null;
  likedDirections: string[];
  dislikedDirections: string[];
  sour: "like" | "dislike" | null;
  cool: "like" | "dislike" | null;
  /** «Хочу попробовать». */
  wishlist: string[];
  /** «Не моё». */
  dismissed: string[];
};
export type GuestBotMix = {
  name: string;
  /** День, когда подали микс, `YYYY-MM-DD`. */
  servedAt: string;
  /** Оценка гостя 1–5; null — не оценил. */
  rating: number | null;
  review: string | null;
  /** Что не понравилось — подписи бота. */
  dislikes: string[];
};
export type GuestBotFavorite = { name: string; /** `YYYY-MM-DD`. */ addedAt: string };
export type GuestBotProfile = {
  /** Когда снимок изменился в боте, `YYYY-MM-DD`; null — неизвестно. */
  changedAt: string | null;
  /** У гостя есть Telegram (бот знает его id). */
  telegram: boolean;
  taste: GuestBotTaste | null;
  /** Новые сверху. */
  mixes: GuestBotMix[];
  favorites: GuestBotFavorite[];
};

/** Бот может прислать микс без названия. */
export const BOT_MIX_NO_NAME = "Микс без названия";

function rec(x: unknown): Record<string, unknown> | null {
  return x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : null;
}
function text(x: unknown): string | null {
  return typeof x === "string" && x.trim() ? x.trim() : null;
}
function texts(x: unknown): string[] {
  if (!Array.isArray(x)) return [];
  return [...new Set(x.flatMap((v) => text(v) ?? []))];
}
function int(x: unknown, min: number, max: number): number | null {
  return typeof x === "number" && Number.isInteger(x) && x >= min && x <= max ? x : null;
}
function side(x: unknown): "like" | "dislike" | null {
  return x === "like" || x === "dislike" ? x : null;
}
/** Момент ISO → [время для сортировки, календарный день в поясе]; кривая дата — null. */
function moment(x: unknown, timeZone: string): [number, string] | null {
  if (typeof x !== "string") return null;
  const t = Date.parse(x);
  if (Number.isNaN(t)) return null;
  return [t, calendarDateInZone(new Date(t).toISOString(), timeZone)];
}

const FALLBACK_ZONE = "Europe/Moscow";
function zoneOf(x: unknown): string {
  if (typeof x !== "string" || !x) return FALLBACK_ZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: x });
    return x;
  } catch {
    return FALLBACK_ZONE;
  }
}

export function parseGuestBotProfile(json: unknown): GuestBotProfile | null {
  const r = rec(json);
  if (!r) return null;
  const timeZone = zoneOf(r.tz);
  const t = rec(r.taste);
  const mixes = (Array.isArray(r.mixes) ? r.mixes : []).flatMap((m) => {
    const o = rec(m);
    const at = o && moment(o.servedAt, timeZone);
    if (!o || !at) return [];
    const mix: GuestBotMix = {
      name: text(o.name) ?? BOT_MIX_NO_NAME,
      servedAt: at[1],
      rating: int(o.rating, 1, 5),
      review: text(o.review),
      dislikes: texts(o.dislikes),
    };
    return [{ at: at[0], mix }];
  });
  // Новые сверху: бот так и шлёт, но порядок не обещан навсегда.
  mixes.sort((a, b) => b.at - a.at);
  return {
    changedAt: moment(r.changedAt, timeZone)?.[1] ?? null,
    telegram: r.telegram === true,
    taste: t
      ? {
          strength: int(t.strength, 1, 10),
          likedDirections: texts(t.likedDirections),
          dislikedDirections: texts(t.dislikedDirections),
          sour: side(t.sour),
          cool: side(t.cool),
          wishlist: texts(t.wishlist),
          dismissed: texts(t.dismissed),
        }
      : null,
    mixes: mixes.map((m) => m.mix),
    favorites: (Array.isArray(r.favorites) ? r.favorites : []).flatMap((f) => {
      const o = rec(f);
      const at = o && moment(o.addedAt, timeZone);
      return o && at ? [{ name: text(o.name) ?? BOT_MIX_NO_NAME, addedAt: at[1] }] : [];
    }),
  };
}

/** «6 из 10». */
export function botStrengthText(strength: number | null): string | null {
  return strength == null ? null : `${strength} из 10`;
}

/**
 * Строки вкуса для блока «Из бота»: крепость, «Любит» / «Не любит» (направления и словами
 * «кислинка», «холодок»), «Хочет попробовать», «Не моё». Пустые строки не возвращаются.
 */
/** `plain` — значение текстом (крепость), иначе — чипами. */
export type GuestBotTasteRow = { label: string; items: string[]; plain: boolean };
export function botTasteRows(taste: GuestBotTaste | null): GuestBotTasteRow[] {
  if (!taste) return [];
  const extra = (want: "like" | "dislike") => [
    ...(taste.sour === want ? ["кислинка"] : []),
    ...(taste.cool === want ? ["холодок"] : []),
  ];
  const strength = botStrengthText(taste.strength);
  const rows: GuestBotTasteRow[] = [
    { label: "Крепость", items: strength ? [strength] : [], plain: true },
    { label: "Любит", items: [...taste.likedDirections, ...extra("like")], plain: false },
    { label: "Не любит", items: [...taste.dislikedDirections, ...extra("dislike")], plain: false },
    { label: "Хочет попробовать", items: taste.wishlist, plain: false },
    { label: "Не моё", items: taste.dismissed, plain: false },
  ];
  return rows.filter((row) => row.items.length > 0);
}
