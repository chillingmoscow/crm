import { usualTimeText, type Arrival } from "./usual-time.ts";

/**
 * Портрет гостя по чекам Quick Resto и резервам (`crm_guest_portrait_get`, миграция 482):
 * что обычно заказывает, какие категории любит, когда приходит и за какими столами сидит,
 * последние визиты. Суммы (`avgCheck12m`, `total` визита) база отдаёт только с правом на
 * подробности гостя; без него — `null`.
 */
export type GuestPortraitItem = { name: string; visits: number; /** Доля визитов с чеком, целые проценты. */ share: number };
export type GuestPortraitLove = { name: string; share: number };
/** `name` — код стола (как «стол 12» в «Резервах»), `title` — его название, `hall` — зал. */
export type GuestPortraitTable = { name: string; title: string | null; hall: string | null; visits: number };
export type GuestPortraitVisitItem = { name: string; quantity: number | null };
export type GuestPortraitVisit = {
  /** Рабочая дата заведения `YYYY-MM-DD`. */
  date: string;
  tables: string[];
  total: number | null;
  items: GuestPortraitVisitItem[];
};
export type GuestPortrait = {
  visits12m: number;
  avgCheck12m: number | null;
  items: GuestPortraitItem[];
  loves: GuestPortraitLove[];
  arrivals: Arrival[];
  tables: GuestPortraitTable[];
  lastVisits: GuestPortraitVisit[];
  /** Первый визит по чекам и резервам; рабочая дата `YYYY-MM-DD`. */
  firstVisit: string | null;
  /** Визитов по чекам и резервам за всё время. */
  came: number;
  /** Час начала рабочего дня заведения — для «Обычно приходит». */
  dayStart: number;
  /**
   * Метрики гостя (миграция 481): визиты из всех источников (и чеки накоплений Quick Resto,
   * и «Последний визит» Notion) — те же, от которых считается статус. `null` — не посчитан.
   */
  metrics: { visitsTotal: number; firstVisit: string | null } | null;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function rec(x: unknown): Record<string, unknown> {
  return x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
}
function list(x: unknown): unknown[] {
  return Array.isArray(x) ? x : [];
}
function num(x: unknown): number | null {
  const n = typeof x === "number" ? x : typeof x === "string" && x.trim() ? Number(x) : NaN;
  return Number.isFinite(n) ? n : null;
}
function count(x: unknown): number {
  const n = num(x);
  return n != null && n > 0 ? Math.round(n) : 0;
}
function text(x: unknown): string | null {
  return typeof x === "string" && x.trim() ? x.trim() : null;
}
function date(x: unknown): string | null {
  return typeof x === "string" && DATE.test(x) ? x : null;
}

/**
 * Ответ базы → портрет. Разбор терпимый: кривой элемент пропускается, а не роняет блок;
 * позиция, категория или стол без названия не показываются.
 */
export function parseGuestPortrait(raw: unknown): GuestPortrait {
  const o = rec(raw);
  const m = o.metrics == null ? null : rec(o.metrics);
  const visitsTotal = m ? num(m.visitsTotal) : null;
  const dayStart = num(o.dayStart);
  return {
    visits12m: count(o.visits12m),
    avgCheck12m: num(o.avgCheck12m),
    items: list(o.items).flatMap((x) => {
      const r = rec(x);
      const name = text(r.name);
      return name ? [{ name, visits: count(r.visits), share: count(r.share) }] : [];
    }),
    loves: list(o.loves).flatMap((x) => {
      const r = rec(x);
      const name = text(r.name);
      return name ? [{ name, share: count(r.share) }] : [];
    }),
    arrivals: list(o.arrivals).flatMap((x) => {
      if (!Array.isArray(x) || x.length !== 2) return [];
      const [d, t] = [num(x[0]), num(x[1])];
      return d != null && t != null ? [[d, t] as Arrival] : [];
    }),
    tables: list(o.tables).flatMap((x) => {
      const r = rec(x);
      const name = text(r.name);
      return name ? [{ name, title: text(r.title), hall: text(r.hall), visits: count(r.visits) }] : [];
    }),
    lastVisits: list(o.lastVisits).flatMap((x) => {
      const r = rec(x);
      const d = date(r.date);
      if (!d) return [];
      return [
        {
          date: d,
          tables: list(r.tables).flatMap((t) => text(t) ?? []),
          total: num(r.total),
          items: list(r.items).flatMap((i) => {
            const ri = rec(i);
            const name = text(ri.name);
            return name ? [{ name, quantity: num(ri.quantity) }] : [];
          }),
        },
      ];
    }),
    firstVisit: date(o.firstVisit),
    came: count(o.came),
    dayStart: dayStart != null && dayStart >= 0 && dayStart < 24 ? Math.floor(dayStart) : 0,
    metrics: visitsTotal != null && visitsTotal >= 0 ? { visitsTotal: Math.round(visitsTotal), firstVisit: date(m?.firstVisit) } : null,
  };
}

/** «в 83% визитов». */
export function portraitShareText(share: number): string {
  return `в ${share}% визитов`;
}

/** «Кальян / Классика ×2»: количество — только если не 1; дробное — с запятой («×0,5»). */
export function portraitItemText(item: GuestPortraitVisitItem): string {
  const q = item.quantity;
  if (q == null || q <= 0 || q === 1) return item.name;
  return `${item.name} ×${q.toLocaleString("ru-RU", { maximumFractionDigits: 3 })}`;
}

/** Позиции визита одной строкой: «Кальян / Классика ×2 · Молочный улун ×3». */
export function portraitVisitItemsText(items: readonly GuestPortraitVisitItem[]): string {
  return items.map(portraitItemText).join(" · ");
}

/** Стол: код и название, если оно другое («5 · Камин»). */
export function portraitTableText(t: Pick<GuestPortraitTable, "name" | "title">): string {
  return t.title && t.title.toLowerCase() !== t.name.toLowerCase() ? `${t.name} · ${t.title}` : t.name;
}

/** «обычно пт–сб, 21:00–23:00» по приходам портрета; привычки нет — null. */
export function portraitUsualTime(p: Pick<GuestPortrait, "arrivals" | "dayStart">): string | null {
  return usualTimeText(p.arrivals, p.dayStart);
}

/**
 * Строки «Из Notion», которые портрет заменяет (решение R3): «Любимые зоны» и «Время
 * посещения» скрываются, как только в портрете есть столы или время прихода; пока их нет
 * (стол и время ещё дочитываются), отметки Notion видны.
 */
export const PORTRAIT_NOTION_KEYS = ["Любимые зоны", "Время посещения"] as const;
export function portraitHidesNotion(p: Pick<GuestPortrait, "tables" | "arrivals"> | null): boolean {
  return p != null && (p.tables.length > 0 || p.arrivals.length > 0);
}
