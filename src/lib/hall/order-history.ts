/**
 * История открытого заказа Quick Resto (`front.openorders.history`, бэк-офис): откуда перенесли
 * заказ и кого в нём авторизовали. Чистый разбор. Дизайн —
 * docs/superpowers/specs/2026-12-07-hall-cash-transfer-design.md и
 * docs/superpowers/specs/2026-12-08-hall-table-guests-design.md.
 */
export type OrderEvent = { type: string; summary: string; time: number };

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Ответ бэк-офиса `{ds:[{object}]}`; другой вид — null. */
function rows(raw: unknown): Obj[] | null {
  const ds = obj(raw)?.ds;
  return Array.isArray(ds) ? ds.map((r) => obj(obj(r)?.object)).filter((o): o is Obj => o !== null) : null;
}

/** `front.openorders/select`: номер на терминале → `id` (он меняется — читать историю сразу). */
export function backOrderIds(raw: unknown): Map<string, number> | null {
  const list = rows(raw);
  if (!list) return null;
  return new Map(
    list.flatMap((o) => (str(o.identifierForClient) && typeof o.id === "number" ? [[str(o.identifierForClient), o.id] as const] : [])),
  );
}

/** Время события: миллисекунды или строка даты. */
const eventTime = (v: unknown): number => (typeof v === "number" ? v : Date.parse(str(v)) || 0);

export function historyEvents(raw: unknown): OrderEvent[] | null {
  return rows(raw)?.map((o) => ({ type: str(o.historyType), summary: str(o.summary), time: eventTime(o.time) })) ?? null;
}

/** Номер заказа, из которого перенесли заказ `number`; не перенос или текст не понят — null. */
export function transferredFrom(events: readonly OrderEvent[], number: string): string | null {
  for (const e of events) {
    if (e.type !== "openTableOrderByTransfer") continue;
    // «Открыт заказ 7 (QDR786) после переноса с 6 (ENQ382) гостей:» — 6 и 7 это названия столов.
    const m = /\(([^()\s]+)\) после переноса с .*\(([^()\s]+)\) гостей/.exec(e.summary.split("\n")[0]);
    if (m && m[1] === number) return m[2];
  }
  return null;
}

/** Что передать базе: старый номер; «?» — перенос, но номер не понят; null — не перенос. */
export function transferOrigin(events: readonly OrderEvent[], number: string): string | null {
  return transferredFrom(events, number) ?? (events.some((e) => e.type === "openTableOrderByTransfer") ? "?" : null);
}

/**
 * Клиенты, авторизованные в заказе: «<имя> (<группа> N%)», как их пишет касса, по порядку
 * авторизации. У гостя заказа («Гость 2») действует последняя авторизация. Номера карты касса
 * здесь не даёт — клиента по этой строке ищет база.
 */
export function authorizedClients(events: readonly OrderEvent[]): string[] {
  // Место в заказе → клиент; порядок мест в Map — порядок их последней записи.
  const seats = new Map<string, string>();
  for (const e of [...events].sort((a, b) => a.time - b.time)) {
    if (e.type !== "authorizeGuests") continue;
    const [first, ...rest] = e.summary.split("\n");
    const label = /^Авторизованы гости\s+(.+?):?\s*$/.exec(first)?.[1];
    if (!label) continue;
    const places = rest.map((l) => /Гость\s+(\d+)/.exec(l)?.[1]).filter((n): n is string => !!n);
    for (const place of places.length ? places : [label]) {
      if (seats.get(place) === label) continue;
      seats.delete(place);
      seats.set(place, label);
    }
  }
  return [...new Set(seats.values())];
}

/** Событий в одной странице бэк-офиса и сколько страниц читаем у одного заказа. */
export const HISTORY_PAGE = 150;
const HISTORY_PAGES = 5;
/** Первая страница короче — это вся история, второй запрос не нужен. */
const HISTORY_SHORT = 50;

/** Вся история заказа постранично: гостя могут авторизовать и в конце долгого вечера. */
export async function allHistoryEvents(read: (start: number) => Promise<unknown>): Promise<OrderEvent[] | null> {
  const all: OrderEvent[] = [];
  // Касса может отдавать меньше, чем просили, — размер страницы берём из первого ответа.
  let size = 0;
  for (let page = 0; page < HISTORY_PAGES; page++) {
    const events = historyEvents(await read(all.length));
    if (!events) return null;
    all.push(...events);
    size ||= events.length;
    if (events.length < size || size < HISTORY_SHORT) break;
  }
  return all;
}

export type PendingNumber = { venueId: string; number: string; again?: boolean };

/**
 * Прочитать истории ожидающих номеров. `record(…, null)` — попытка засчитывается номеру, поэтому
 * только когда спрашивали именно его: бэк-офис не пустил или не отдал список (`unavailable`) и
 * 429 (`limited`) номерам ничего не пишут.
 */
export async function readPendingHistories(o: {
  pending: readonly PendingNumber[];
  limit: number;
  open: () => { orders: () => Promise<unknown>; history: (id: number, start: number) => Promise<unknown> };
  record: (p: PendingNumber, events: OrderEvent[] | null) => Promise<void>;
  isRateLimit: (e: unknown) => boolean;
  warn: (text: string) => void;
}): Promise<"done" | "limited" | "unavailable"> {
  let source: ReturnType<typeof o.open>;
  let ids: Map<string, number> | null;
  try {
    source = o.open();
    ids = backOrderIds(await source.orders());
  } catch (e) {
    if (o.isRateLimit(e)) return "limited";
    ids = null;
  }
  if (!ids) {
    o.warn("бэк-офис не отдал открытые заказы");
    return "unavailable";
  }
  for (const p of o.pending.slice(0, o.limit)) {
    let events: OrderEvent[] | null = null;
    try {
      const id = ids.get(p.number);
      if (id !== undefined) events = await allHistoryEvents((start) => source.history(id, start));
    } catch (e) {
      if (o.isRateLimit(e)) return "limited";
      o.warn("история заказа не прочитана");
    }
    await o.record(p, events);
  }
  return "done";
}
