import { mapBrief, type GuestBrief } from "../hall/map.ts";
import { guestStatus, type GuestStatus } from "./status.ts";

/**
 * «Кого вернуть» (миграция 500): вкладки, каналы связи и разбор ответа
 * `crm_guest_win_back`. Порядок вкладок — как в базе и на экране.
 */
export const WIN_BACK_TABS = ["cooling", "not_returned", "slowing", "lost"] as const;
export type WinBackTab = (typeof WIN_BACK_TABS)[number];

export const WIN_BACK_TAB_LABELS: Record<WinBackTab, string> = {
  cooling: "Остывают",
  not_returned: "Не вернулись",
  slowing: "Ходят реже",
  lost: "Пропали",
};

/** Вкладка из адреса (`?tab=`); незнакомое значение — «Остывают». */
export function winBackTab(value: unknown): WinBackTab {
  return typeof value === "string" && (WIN_BACK_TABS as readonly string[]).includes(value)
    ? (value as WinBackTab)
    : "cooling";
}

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

export type WinBackContact = {
  /** Момент контакта (timestamptz). */
  at: string;
  channel: ContactChannel;
  outcome: string | null;
};

export type WinBackRow = {
  id: string;
  name: string | null;
  photoPath: string | null;
  /** Первый номер гостя, `+7…`; null — номера нет. */
  phone: string | null;
  status: GuestStatus;
  /** С какой рабочей даты статус такой (`YYYY-MM-DD`). */
  statusSince: string | null;
  intervalDays: number | null;
  /** Рабочая дата последнего визита (`YYYY-MM-DD`). */
  lastVisit: string | null;
  visits12m: number | null;
  avgCheck12m: number | null;
  brief: GuestBrief | null;
  /** Последний контакт (старше срока скрытия — иначе гостя в списке нет). */
  lastContact: WinBackContact | null;
};

export type WinBackCounts = Record<WinBackTab, number>;

export type WinBackList = {
  tab: WinBackTab;
  total: number;
  counts: WinBackCounts;
  rows: WinBackRow[];
};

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

function parseContact(raw: unknown): WinBackContact | null {
  const c = obj(raw);
  const at = str(c.at);
  const channel = c.channel;
  if (!at || Number.isNaN(Date.parse(at))) return null;
  if (typeof channel !== "string" || !(CONTACT_CHANNELS as readonly string[]).includes(channel)) return null;
  return { at, channel: channel as ContactChannel, outcome: str(c.outcome) };
}

/** Номер из базы — `+7…`; «+7» без цифр (номера нет) — null. */
function phone(v: unknown): string | null {
  const s = str(v);
  return s && /^\+7\d+$/.test(s) ? s : null;
}

function parseRow(raw: unknown): WinBackRow | null {
  const r = obj(raw);
  const id = str(r.id);
  const status = guestStatus(r.status);
  if (!id || !status) return null;
  return {
    id,
    name: str(r.name),
    photoPath: str(r.photoPath),
    phone: phone(r.phone),
    status,
    statusSince: date(r.statusSince),
    intervalDays: num(r.intervalDays),
    lastVisit: date(r.lastVisit),
    visits12m: num(r.visits12m),
    avgCheck12m: num(r.avgCheck12m),
    brief: mapBrief(r.brief),
    lastContact: r.lastContact == null ? null : parseContact(r.lastContact),
  };
}

/**
 * Ответ `crm_guest_win_back`: кривая строка пропускается, а не роняет список; число на
 * вкладке без значения — 0.
 */
export function parseWinBack(raw: unknown): WinBackList {
  const o = obj(raw);
  const c = obj(o.counts);
  const rows = (Array.isArray(o.rows) ? o.rows : []).flatMap((r) => {
    const row = parseRow(r);
    return row ? [row] : [];
  });
  return {
    tab: winBackTab(o.tab),
    total: count(o.total),
    counts: Object.fromEntries(WIN_BACK_TABS.map((t) => [t, count(c[t])])) as WinBackCounts,
    rows,
  };
}

/** «Любит: Кальяны, Чай» — любимые категории из выжимки портрета; пусто — null. */
export function winBackLovesText(brief: GuestBrief | null): string | null {
  if (!brief?.loves.length) return null;
  return `Любит: ${brief.loves.join(", ")}`;
}

/** «Обычно: Классика, Молочный улун» — 2–3 позиции из выжимки; пусто — null. */
export function winBackItemsText(brief: GuestBrief | null): string | null {
  if (!brief?.items.length) return null;
  return `Обычно: ${brief.items.slice(0, 3).join(", ")}`;
}

/** «12.11» — день и месяц момента в поясе заведения; другой год — «12.11.2025». */
export function contactDateText(at: string, timeZone: string, today?: string | null): string {
  const d = new Date(at);
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", timeZone }).formatToParts(d);
  } catch {
    parts = new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Moscow" }).formatToParts(d);
  }
  const part = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const year = part("year");
  const sameYear = !today || today.slice(0, 4) === year;
  return `${part("day")}.${part("month")}${sameYear ? "" : `.${year}`}`;
}

/** «Связывались 12.11: звонок, обещал прийти» — прошлый контакт в строке списка. */
export function lastContactText(contact: WinBackContact, timeZone: string, today?: string | null): string {
  const what = [CHANNEL_IN_TEXT[contact.channel], contact.outcome].filter(Boolean).join(", ");
  return `Связывались ${contactDateText(contact.at, timeZone, today)}: ${what}`;
}

/** Сегодняшняя календарная дата в поясе заведения, `YYYY-MM-DD`. */
export function todayIn(timeZone: string, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}
