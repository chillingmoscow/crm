/**
 * История открытого заказа Quick Resto (`front.openorders.history`, бэк-офис): откуда перенесли
 * заказ. Чистый разбор. Дизайн — docs/superpowers/specs/2026-12-07-hall-cash-transfer-design.md.
 */
export type OrderEvent = { type: string; summary: string };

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

export function historyEvents(raw: unknown): OrderEvent[] | null {
  return rows(raw)?.map((o) => ({ type: str(o.historyType), summary: str(o.summary) })) ?? null;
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
