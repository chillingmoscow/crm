import { usualTimeText, type Arrival } from "./usual-time.ts";
import { fullGuestStatusRules, type GuestStatusRules } from "./status.ts";

/**
 * Портрет гостя по чекам Quick Resto и резервам (`crm_guest_portrait_get`, миграция 489):
 * что обычно заказывает, какие категории любит, когда приходит и за какими столами сидит,
 * последние визиты. Суммы (`avgCheck12m`, `total` визита) база отдаёт только с правом на
 * подробности гостя; без него — `null`.
 */
export type GuestPortraitItem = { name: string; visits: number; /** Доля визитов с чеком, целые проценты. */ share: number };
export type GuestPortraitLove = { name: string; share: number };
/** `name` — код стола (как «стол 12» в «Резервах»), `title` — его название, `hall` — зал. */
export type GuestPortraitTable = { name: string; title: string | null; hall: string | null; visits: number };
export type GuestPortraitVisitItem = { name: string; quantity: number | null };
/**
 * Откуда визит (миграция 493): чек заведения, только резерв, чек накоплений Quick Resto или
 * «Последний визит» из Notion. У двух последних нет стола, позиций и суммы.
 */
export type GuestPortraitVisitKind = "check" | "reservation" | "accrual" | "notion";
const VISIT_KINDS: readonly string[] = ["check", "reservation", "accrual", "notion"];
export type GuestPortraitVisit = {
  /** Рабочая дата заведения `YYYY-MM-DD`. */
  date: string;
  /** Нет (база раньше 493) — null: подпись как у визита с чеком. */
  kind: GuestPortraitVisitKind | null;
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
  /**
   * Визитов за всё время по правилу метрик (миграция 493): чеки, чеки накоплений, резервы;
   * дата Notion — только если она раньше первого нашего визита. Равно `metrics.visitsTotal`.
   */
  came: number;
  /** Дней в «Последних визитах» (с днём Notion, не вошедшим в `came`): для «показаны последние 5 из N». */
  visitDays: number;
  /** Дней с чеками за 12 месяцев: 0 — «Пока нет визитов с чеками за год». */
  checks12m: number;
  /** Час начала рабочего дня заведения — для «Обычно приходит». */
  dayStart: number;
  /**
   * Метрики гостя (миграция 481): визиты из всех источников (и чеки накоплений Quick Resto,
   * и «Последний визит» Notion) — те же, от которых считается статус. `null` — не посчитан.
   */
  metrics: GuestPortraitMetrics | null;
};
/**
 * Метрики гостя для сводки и трендов. Средние чеки — только с правом на подробности (иначе
 * `null`). `trend*` — пороги «Ходит реже» заведения (по умолчанию 90 дней, 0,5, от 4 визитов).
 */
export type GuestPortraitMetrics = {
  visitsTotal: number;
  firstVisit: string | null;
  visits12m: number | null;
  visits90d: number | null;
  visitsPrev90d: number | null;
  avgCheck12m: number | null;
  avgCheck90d: number | null;
  trendDays: number;
  trendRatio: number;
  trendMin: number;
  /** Пороги статусов заведения (все ключи); нет (база раньше 493) — по умолчанию. */
  rules: GuestStatusRules;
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
  const rule = (x: unknown, def: number, min: number, max: number) => {
    const n = num(x);
    return n != null && n >= min && n <= max ? n : def;
  };
  const visits = (x: unknown) => (num(x) == null ? null : count(x));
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
          kind: typeof r.kind === "string" && VISIT_KINDS.includes(r.kind) ? (r.kind as GuestPortraitVisitKind) : null,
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
    visitDays: count(o.visitDays),
    checks12m: count(o.checks12m),
    dayStart: dayStart != null && dayStart >= 0 && dayStart < 24 ? Math.floor(dayStart) : 0,
    metrics:
      m && visitsTotal != null && visitsTotal >= 0
        ? {
            visitsTotal: Math.round(visitsTotal),
            firstVisit: date(m.firstVisit),
            visits12m: visits(m.visits12m),
            visits90d: visits(m.visits90d),
            visitsPrev90d: visits(m.visitsPrev90d),
            avgCheck12m: num(m.avgCheck12m),
            avgCheck90d: num(m.avgCheck90d),
            // Границы — как у порогов статусов (GUEST_STATUS_RULE_LIMITS).
            trendDays: rule(m.trendDays, 90, 1, 730),
            trendRatio: rule(m.trendRatio, 0.5, 0.1, 0.9),
            trendMin: rule(m.trendMin, 4, 1, 50),
            rules: fullGuestStatusRules(rec(m.rules)),
          }
        : null,
  };
}

/**
 * Заголовок визита: стол; у чека или резерва без стола — «Стол не указан»; у чека накоплений и
 * визита из Notion стола нет по определению — заголовка нет (null), остаётся дата.
 */
export function lastVisitTitle(v: Pick<GuestPortraitVisit, "kind" | "tables">): string | null {
  if (v.tables.length) return `${v.tables.length > 1 ? "Столы" : "Стол"} ${v.tables.join(", ")}`;
  return v.kind === "accrual" || v.kind === "notion" ? null : "Стол не указан";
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
 * Строки «Из Notion», которые портрет заменяет (решение R3): «Любимые зоны» — как только в
 * портрете есть столы, «Время посещения» — как только из приходов складывается «Обычно
 * приходит». Пока их нет (стол и время ещё дочитываются), отметки Notion видны.
 */
export function portraitHiddenNotionKeys(p: Pick<GuestPortrait, "tables" | "arrivals" | "dayStart"> | null): string[] {
  if (!p) return [];
  return [
    ...(p.tables.length > 0 ? ["Любимые зоны"] : []),
    ...(portraitUsualTime(p) != null ? ["Время посещения"] : []),
  ];
}

/** «Чаще» — визитов за последний период не меньше вдвое больше, чем за предыдущий, и от стольких. */
const MORE_FACTOR = 2;
const MORE_MIN = 4;
/** Средний чек за 90 дней отличается от годового на столько или больше — стрелка. */
const CHECK_SHIFT = 0.2;

/**
 * Тренд визитов у «Визитов за год»: «less» — то же правило, что статус «Ходит реже» (за
 * последние trendDays дней визитов не больше trendRatio от предыдущих, где их было от
 * trendMin); «more» — вдвое больше предыдущих (где был хотя бы один: новому гостю «раньше»
 * не с чем сравнить) и от 4 визитов. Иначе или без метрик — null.
 */
export function portraitVisitTrend(m: GuestPortraitMetrics | null): "less" | "more" | null {
  if (!m || m.visits90d == null || m.visitsPrev90d == null) return null;
  if (m.visitsPrev90d >= m.trendMin && m.visits90d <= m.trendRatio * m.visitsPrev90d) return "less";
  if (m.visitsPrev90d >= 1 && m.visits90d >= MORE_FACTOR * m.visitsPrev90d && m.visits90d >= MORE_MIN) return "more";
  return null;
}

/** Тренд среднего чека: за 90 дней на 20% и больше выше (`up`) или ниже (`down`) годового. */
export function portraitCheckTrend(m: GuestPortraitMetrics | null): "up" | "down" | null {
  if (!m || m.avgCheck12m == null || m.avgCheck90d == null || m.avgCheck12m <= 0) return null;
  const shift = (m.avgCheck90d - m.avgCheck12m) / m.avgCheck12m;
  // Допуск на округление дроби: 1 200 ₽ против 1 000 ₽ — ровно 20%.
  if (shift >= CHECK_SHIFT - 1e-9) return "up";
  if (shift <= -CHECK_SHIFT + 1e-9) return "down";
  return null;
}
