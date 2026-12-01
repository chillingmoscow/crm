import { countRu } from "../format/plural.ts";
import { formatClock } from "./time.ts";

/**
 * Открытые заказы Quick Resto на столах «Резервов» (миграция 485): «Занят по кассе ·
 * 3 690 ₽ · 1 гость · с 17:42». Чистый модуль: разбор ответа `front.openorders`, правило
 * «какому ответу верим», подписи экрана. Опрос — `open-orders-sync.ts`.
 */

/** Заказ из ответа Quick Resto. `qrTableId` — тот же id, что `venue_tables.quickresto_table_id`. */
export type OpenOrder = {
  /** `id` в front.openorders: у других API Quick Resto он другой — заказ узнаём по столу и времени открытия. */
  orderId: number;
  qrTableId: number;
  /** Время открытия, ISO (UTC). */
  openedAt: string;
  /** Неоплаченный остаток, ₽. */
  total: number;
  guests: number;
  waiter: string | null;
};

/** Заказ на столе экрана (`crm_hall_day.openOrders`). */
export type HallOpenOrder = {
  tableId: string;
  orderId: number;
  openedAt: string;
  /** Время открытия в минутах рабочего дня экрана. */
  openedMin: number;
  total: number;
  guests: number;
  waiter: string | null;
};

/** Ответ дольше этого — не верим ему (прод 01.12.2026: ~15 с с пустым списком при открытых заказах). */
export const OPEN_ORDERS_SLOW_MS = 10_000;
/** Пустой список, пришедший дольше этого, — не верим. */
export const OPEN_ORDERS_EMPTY_SLOW_MS = 3_000;
/** Сбой короче этого экран не показывает: один-два неудачных опроса — не повод для пометки. */
export const ORDERS_DOWN_QUIET_MS = 180_000;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const posInt = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null);
const finite = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/**
 * Список `front.openorders` → заказы на столах. Не массив — null (ответ не понят: ему не
 * верим). Заказ без стола (с собой), на удалённом столе, без `id` или времени открытия —
 * пропускается. `identifierForClient` и прочее не берём.
 */
export function parseOpenOrders(raw: unknown): OpenOrder[] | null {
  if (!Array.isArray(raw)) return null;
  const out: OpenOrder[] = [];
  for (const item of raw) {
    const r = obj(item);
    if (!r) continue;
    const table = obj(r.table);
    const orderId = posInt(r.id);
    const qrTableId = table ? posInt(table.id) : null;
    const opened = typeof r.openTime === "string" ? Date.parse(r.openTime) : NaN;
    if (!table || table.deleted === true || orderId === null || qrTableId === null || !Number.isFinite(opened)) continue;
    const waiter = obj(r.currentWaiter);
    const name = waiter && typeof waiter.title === "string" ? waiter.title.trim() : "";
    out.push({
      orderId,
      qrTableId,
      openedAt: new Date(opened).toISOString(),
      total: Math.round(finite(r.tableOrderTotalMinusPayment) * 100) / 100,
      guests: Math.max(0, Math.min(500, Math.trunc(finite(r.openGuestCount)))),
      waiter: name ? name.slice(0, 120) : null,
    });
  }
  return out;
}

/**
 * Верим ли ответу: медленный (дольше 10 с) или пустой после долгого ожидания (дольше 3 с) —
 * нет; тогда состояние столов не меняем. `count` — строк в ответе Quick Resto.
 */
export function trustOpenOrders(p: { elapsedMs: number; count: number }): boolean {
  if (!(p.elapsedMs <= OPEN_ORDERS_SLOW_MS)) return false;
  return p.count > 0 || p.elapsedMs <= OPEN_ORDERS_EMPTY_SLOW_MS;
}

/** «17:42» в поясе заведения. */
function clockIn(at: Date, tz: string): string {
  return new Intl.DateTimeFormat("ru-RU", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
}

/** «Занят по кассе · 3 690 ₽ · 1 гость · с 17:42»; гостей на кассе не указали — без них. */
export function cashierText(o: { total: number; guests: number; openedAt: string }, tz: string): string {
  const money = `${new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 }).format(Math.round(o.total))} ₽`;
  const parts = ["Занят по кассе", money];
  if (o.guests > 0) parts.push(countRu(o.guests, "гость", "гостя", "гостей"));
  parts.push(`с ${clockIn(new Date(o.openedAt), tz)}`);
  return parts.join(" · ");
}

/** Тихая пометка в шапке: «касса не отвечает с 17:40» — после 3 минут сбоя; иначе null. */
export function ordersDownText(since: string | null, now: Date, tz: string): string | null {
  if (!since) return null;
  const at = Date.parse(since);
  if (!Number.isFinite(at) || now.getTime() - at < ORDERS_DOWN_QUIET_MS) return null;
  return `касса не отвечает с ${clockIn(new Date(at), tz)}`;
}

/**
 * Заказы по столам: на столе несколько заказов — одна запись с суммой остатков и гостей,
 * временем и официантом самого раннего.
 */
export function tableOrders(orders: readonly HallOpenOrder[]): Map<string, HallOpenOrder> {
  const out = new Map<string, HallOpenOrder>();
  const sorted = [...orders].sort((a, b) => Date.parse(a.openedAt) - Date.parse(b.openedAt));
  for (const o of sorted) {
    const prev = out.get(o.tableId);
    out.set(o.tableId, prev ? { ...prev, total: prev.total + o.total, guests: prev.guests + o.guests } : { ...o });
  }
  return out;
}

/** Кого опрашивать (`crm_open_orders_targets`): столы заведения — id стола Quick Resto → id стола. */
export type OpenOrdersTarget = {
  accountId: string;
  venues: { venueId: string; tables: Record<string, string> }[];
};

/** Строка `crm_open_orders_save`. */
export type OpenOrderRow = {
  venueId: string;
  tableId: string;
  orderId: number;
  openedAt: string;
  total: number;
  guests: number;
  waiter: string | null;
};

/** Ответ `crm_open_orders_targets` → цели опроса; кривые записи отбрасываются. */
export function parseOpenOrdersTargets(raw: unknown): OpenOrdersTarget[] {
  if (!Array.isArray(raw)) return [];
  const out: OpenOrdersTarget[] = [];
  for (const item of raw) {
    const a = obj(item);
    if (!a || typeof a.accountId !== "string") continue;
    const venues = (Array.isArray(a.venues) ? a.venues : []).flatMap((v) => {
      const x = obj(v);
      if (!x || typeof x.venueId !== "string") return [];
      const tables = Object.fromEntries(
        Object.entries(obj(x.tables) ?? {}).filter((e): e is [string, string] => typeof e[1] === "string"),
      );
      return [{ venueId: x.venueId, tables }];
    });
    out.push({ accountId: a.accountId, venues });
  }
  return out;
}

/**
 * Итог одного опроса аккаунта: верим ответу — строки заказов на связанных столах каждого
 * заведения (`ok: true`, пустой список освобождает столы); не верим — `ok: false`, состояние
 * столов не меняем. «Пусто» — по числу строк Quick Resto (заказы с собой тоже строки).
 */
export function openOrdersOutcome(
  target: OpenOrdersTarget,
  read: { raw: unknown; elapsedMs: number },
): { ok: true; rows: OpenOrderRow[]; ambiguous: number } | { ok: false; reason: "unparsed" | "distrusted" } {
  const orders = parseOpenOrders(read.raw);
  if (orders === null) return { ok: false, reason: "unparsed" };
  if (!trustOpenOrders({ elapsedMs: read.elapsedMs, count: (read.raw as unknown[]).length })) return { ok: false, reason: "distrusted" };
  // Стол Quick Resto → стол заведения. Один id связан со столами нескольких заведений аккаунта —
  // неясно, где заказ: такой стол пропускаем (`ambiguous`), а не размножаем заказ.
  const where = new Map<string, { venueId: string; tableId: string }[]>();
  for (const v of target.venues) {
    for (const [qr, tableId] of Object.entries(v.tables)) where.set(qr, [...(where.get(qr) ?? []), { venueId: v.venueId, tableId }]);
  }
  const rows: OpenOrderRow[] = [];
  const ambiguous = new Set<string>();
  for (const o of orders) {
    const hits = where.get(String(o.qrTableId)) ?? [];
    if (hits.length > 1) {
      ambiguous.add(String(o.qrTableId));
      continue;
    }
    const [hit] = hits;
    if (!hit) continue;
    rows.push({ venueId: hit.venueId, tableId: hit.tableId, orderId: o.orderId, openedAt: o.openedAt, total: o.total, guests: o.guests, waiter: o.waiter });
  }
  return { ok: true, rows, ambiguous: ambiguous.size };
}

/** Второй опрос тика — через столько от его начала. */
export const OPEN_ORDERS_SECOND_AFTER_MS = 30_000;
/** Сколько нужно опросу: ожидание ответа Quick Resto (`OPEN_ORDERS_TIMEOUT_MS`, 12 с). */
export const OPEN_ORDERS_POLL_BUDGET_MS = 12_000;

/**
 * Можно ли ещё начинать запрос: до срока тика осталось не меньше ожидания ответа. Запрос
 * ждёт своей очереди к Quick Resto (`salesRead`) — проверяют, когда очередь его отпустила.
 */
export function openOrdersReadAllowed(now: number, deadline: number): boolean {
  return now + OPEN_ORDERS_POLL_BUDGET_MS <= deadline;
}

/**
 * Опросы одного минутного тика: сразу и, если второй успеет до `deadline`, — через
 * `secondAfterMs` от начала (задержка новости ~30 с вместо минуты). Успеет ли — проверяется
 * после первого опроса и ещё раз после паузы. Сбой опроса считается ошибкой и не бросается.
 * `poll` получает срок — запрос, отпущенный очередью позже, не идёт. `now`/`sleep` — для тестов.
 */
export async function runOpenOrdersTicks(o: {
  deadline: number;
  secondAfterMs?: number;
  poll: (deadline: number) => Promise<{ changed: number; errors: number }>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<{ polls: number; changed: number; errors: number }> {
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const second = now() + (o.secondAfterMs ?? OPEN_ORDERS_SECOND_AFTER_MS);
  const total = { polls: 0, changed: 0, errors: 0 };
  const once = async () => {
    total.polls++;
    try {
      const r = await o.poll(o.deadline);
      total.changed += r.changed;
      total.errors += r.errors;
    } catch {
      total.errors++;
    }
  };
  if (!openOrdersReadAllowed(now(), o.deadline)) return total;
  await once();
  if (!openOrdersReadAllowed(Math.max(now(), second), o.deadline)) return total;
  const wait = second - now();
  if (wait > 0) await sleep(wait);
  if (openOrdersReadAllowed(now(), o.deadline)) await once();
  return total;
}

/**
 * Вопрос перед посадкой на столы с открытым заказом на кассе: «На столе 8 открыт заказ на
 * кассе с 17:42. Всё равно посадить?»; заказов нет — null. Несколько столов — время самого
 * раннего заказа.
 */
export function cashierSeatQuestion(
  tables: readonly { code: string; order: Pick<HallOpenOrder, "openedAt"> | null | undefined }[],
  tz: string,
  verb = "посадить",
): string | null {
  const busy = tables.filter((t): t is { code: string; order: Pick<HallOpenOrder, "openedAt"> } => !!t.order);
  if (busy.length === 0) return null;
  const first = Math.min(...busy.map((t) => Date.parse(t.order.openedAt)));
  const where = busy.length === 1 ? `На столе ${busy[0].code}` : `На столах ${busy.map((t) => t.code).join(", ")}`;
  return `${where} открыт заказ на кассе с ${clockIn(new Date(first), tz)}. Всё равно ${verb}?`;
}

/** Резерв на столе ближе этого — к строке кассы добавляется «· резерв 19:30». */
export const CASHIER_NEXT_WITHIN_MIN = 120;

/**
 * Строка кассы на карточке стола: `cashierText` и, если следующий резерв стола начнётся в
 * ближайшие 2 часа, «· резерв 19:30» — строка кассы заменяет «Дальше …», а гости по кассе и
 * скорый резерв — тот самый конфликт, который хостес должна видеть.
 */
export function cashierCaption(
  o: { total: number; guests: number; openedAt: string },
  next: { startMin: number } | null,
  nowMin: number,
  tz: string,
): string {
  const base = cashierText(o, tz);
  return next && next.startMin - nowMin <= CASHIER_NEXT_WITHIN_MIN ? `${base} · резерв ${formatClock(next.startMin)}` : base;
}
