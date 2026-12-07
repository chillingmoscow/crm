import { mapBrief, type GuestBrief } from "../hall/map.ts";
import { GUEST_TABS, fullGuestStatusRules, type GuestStatusRules, type GuestTab } from "./status.ts";

/**
 * Работа с остывающими гостями на вкладках статусов страницы «Гости» (миграции 500, 507):
 * каналы связи, разбор новых полей строки списка (`crm_guest_list`) и чисел вкладок
 * (`crm_guest_status_counts`), тексты пометок.
 */

export const CONTACT_CHANNELS = ["call", "telegram", "whatsapp", "other"] as const;
export type ContactChannel = (typeof CONTACT_CHANNELS)[number];

/** Подпись канала в окне «Связались». */
export const CONTACT_CHANNEL_LABELS: Record<ContactChannel, string> = {
  call: "Звонок",
  telegram: "Telegram",
  whatsapp: "WhatsApp",
  other: "Другое",
};
/** Канал внутри фразы: «Связывались 12.11: звонок, …» (как заметка «Связались (звонок)»). */
const CHANNEL_IN_TEXT: Record<ContactChannel, string> = {
  call: "звонок",
  telegram: "Telegram",
  whatsapp: "WhatsApp",
  other: "другое",
};

/** Итог разговора — до 300 знаков (как проверяет база). */
export const CONTACT_OUTCOME_MAX = 300;

export type GuestContact = {
  /** Момент контакта (timestamptz). */
  at: string;
  /** Рабочая дата заведения, в которую связались (`YYYY-MM-DD`): контакт в 01:00 — вечер накануне. */
  date: string;
  channel: ContactChannel;
  outcome: string | null;
};

/** Поля строки списка гостей для вкладок статусов (507). */
export type GuestRowExtras = {
  /** Всего визитов в заведении; 0 — визитов нет. */
  visitsTotal: number;
  /** Визитов за 12 месяцев в заведении; 0 — нет. */
  visits12m: number;
  /** Обычный перерыв между визитами, дней (медиана); null — не посчитан. */
  intervalDays: number | null;
  /** Средний чек за 12 месяцев; null — чеков нет. */
  avgCheck12m: number | null;
  /** Выжимка портрета: любимые категории и позиции. */
  brief: GuestBrief | null;
  /** «Тихий»: «Не беспокоить» или недавний контакт — внизу вкладки статуса. */
  quiet: boolean;
  /** Последний контакт в заведении; null — не было или нет права на подробности. */
  lastContact: GuestContact | null;
  /** «Не беспокоить»; null — нет права на подробности. */
  dnd: boolean | null;
};

export type GuestStatusCounts = Record<GuestTab, number>;

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const count = (v: unknown): number => {
  const n = num(v);
  return n != null && n >= 0 ? Math.trunc(n) : 0;
};
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const date = (v: unknown): string | null => {
  const s = str(v);
  return s && DATE.test(s.slice(0, 10)) ? s.slice(0, 10) : null;
};

function parseContact(raw: unknown): GuestContact | null {
  const c = obj(raw);
  const at = str(c.at);
  const day = date(c.date);
  const channel = c.channel;
  if (!at || Number.isNaN(Date.parse(at)) || !day) return null;
  if (typeof channel !== "string" || !(CONTACT_CHANNELS as readonly string[]).includes(channel)) return null;
  return { at, date: day, channel: channel as ContactChannel, outcome: str(c.outcome) };
}

/**
 * Новые поля строки `crm_guest_list` (507). Кривое значение — как «нет»: визитов 0,
 * остальное null, «тихий» — нет; список из-за него не падает.
 */
export function parseGuestRowExtras(raw: unknown): GuestRowExtras {
  const r = obj(raw);
  return {
    visitsTotal: count(r.visitsTotal),
    visits12m: count(r.visits12m),
    intervalDays: num(r.intervalDays),
    avgCheck12m: num(r.avgCheck12m),
    brief: mapBrief(r.brief),
    quiet: r.quiet === true,
    lastContact: r.lastContact == null ? null : parseContact(r.lastContact),
    dnd: typeof r.dnd === "boolean" ? r.dnd : null,
  };
}

/** Вкладки страницы: числа и действующие пороги статусов заведения (нет в ответе — null). */
export type GuestTabsData = { counts: GuestStatusCounts; rules: GuestStatusRules | null };

/** Ответ `crm_guest_status_counts` целиком: числа вкладок и пороги `rules`. */
export function parseGuestTabsData(raw: unknown): GuestTabsData {
  const r = obj(raw).rules;
  return {
    counts: parseGuestStatusCounts(raw),
    rules: r && typeof r === "object" && !Array.isArray(r) ? fullGuestStatusRules(r as Record<string, unknown>) : null,
  };
}

/** Ответ `crm_guest_status_counts`: число на вкладке без значения — 0. */
export function parseGuestStatusCounts(raw: unknown): GuestStatusCounts {
  const c = obj(raw);
  return Object.fromEntries(GUEST_TABS.map((t) => [t, count(c[t])])) as GuestStatusCounts;
}

/** «Любит: Кальяны, Чай» — любимые категории из выжимки портрета; пусто — null. */
export function guestLovesText(brief: GuestBrief | null): string | null {
  if (!brief?.loves.length) return null;
  return `Любит: ${brief.loves.join(", ")}`;
}

/** «Обычно: Классика, Молочный улун» — 2–3 позиции из выжимки; пусто — null. */
export function guestItemsText(brief: GuestBrief | null): string | null {
  if (!brief?.items.length) return null;
  return `Обычно: ${brief.items.slice(0, 3).join(", ")}`;
}

/** «12.11» — рабочая дата (`YYYY-MM-DD`) днём и месяцем; другой год — «12.11.2025». */
export function contactDateText(date: string, today?: string | null): string {
  const [y, m, d] = date.split("-");
  const sameYear = !today || today.slice(0, 4) === y;
  return `${d}.${m}${sameYear ? "" : `.${y}`}`;
}

/** «Связывались 12.11: звонок, обещал прийти» — прошлый контакт под именем гостя. */
export function lastContactText(contact: GuestContact, today?: string | null): string {
  const what = [CHANNEL_IN_TEXT[contact.channel], contact.outcome].filter(Boolean).join(", ");
  return `Связывались ${contactDateText(contact.date, today)}: ${what}`;
}

/** «за год 14» — визиты за 12 месяцев под общим числом. */
export function visitsYearText(visits12m: number): string {
  return `за год ${visits12m.toLocaleString("ru-RU")}`;
}
