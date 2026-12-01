// Дочитывание стола и времени чеков истории гостей (полоса 11, третий шаг): чек из
// накоплений приходит без стола и времени, их отдаёт только полный чек Quick Resto.
// Только чтение Quick Resto. Разбор — как `normalizeDetail` в sales/calculate.ts.

import { qrTime } from "../sales/calculate.ts";

export type CheckTimes = {
  orderId: number;
  openedAt: string | null;
  closedAt: string | null;
  tableId: number | null;
  tableTitle: string | null;
};

/** Полный чек Quick Resto → стол и время. `null` (чека нет в Quick Resto) — всё пусто. */
export function parseCheckTimes(orderId: number, raw: unknown): CheckTimes {
  const empty: CheckTimes = {
    orderId,
    openedAt: null,
    closedAt: null,
    tableId: null,
    tableTitle: null,
  };
  if (raw == null) return empty;
  if (typeof raw !== "object") throw new Error("Ответ Quick Resto не похож на чек");
  const r = raw as Record<string, unknown>;
  const d = (r.data ?? r) as Record<string, unknown>;
  if (d.id != null && Number(d.id) !== orderId)
    throw new Error("Детали относятся к другому чеку");
  const table = d.table as { id?: unknown; title?: unknown } | null | undefined;
  const tableId = table?.id == null || table.id === "" ? NaN : Number(table.id);
  return {
    orderId,
    openedAt: qrTime(d.tableOrderCreateTime),
    closedAt: qrTime(d.createDate),
    tableId: Number.isFinite(tableId) ? tableId : null,
    tableTitle: table?.title == null ? null : String(table.title),
  };
}

/** Запас до конца хода: чек читается ≈ 0,5 с, пачка записывается после. */
export const CHECK_ROOM_MS = 3_000;
const BATCH = 50;

type Db = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }> };
type Source = { detailOrNull: (id: number) => Promise<Record<string, unknown> | null> };

async function rpc<T>(db: Db, fn: string, args: Record<string, unknown>) {
  const r = await db.rpc(fn, args);
  if (r.error) throw Error(r.error.message);
  return r.data as T;
}

/** Пачка чеков без стола и времени до конца хода. Прочитанное записывается и при
 * сбое чтения (в том числе 429): ошибка пробрасывается после записи. Чек, который не
 * разобрался, записывается пустым — иначе он вечно стоял бы первым в очереди. */
export async function readCheckTimes(
  db: Db,
  source: Source,
  venue: { venueId: string },
  deadline: number,
  counts: { checkTimes: number },
): Promise<void> {
  while (Date.now() < deadline - CHECK_ROOM_MS) {
    const raw = await rpc<unknown>(db, "crm_guest_check_times_next", {
      p_venue: venue.venueId,
      p_limit: BATCH,
    });
    const ids = (Array.isArray(raw) ? raw : [])
      .map(Number)
      .filter((n) => Number.isSafeInteger(n) && n > 0);
    if (!ids.length) return;
    const rows: CheckTimes[] = [];
    let failure: unknown;
    let broken = 0;
    for (const id of ids) {
      if (Date.now() >= deadline - CHECK_ROOM_MS) break;
      let check: Record<string, unknown> | null;
      try {
        check = await source.detailOrNull(id);
      } catch (e) {
        failure = e;
        break;
      }
      try {
        rows.push(parseCheckTimes(id, check));
      } catch {
        broken++;
        rows.push(parseCheckTimes(id, null));
      }
    }
    if (rows.length) {
      await rpc(db, "crm_guest_check_times_save", { p_venue: venue.venueId, p_rows: rows });
      counts.checkTimes += rows.length;
    }
    if (broken)
      console.error(
        `[guest-qr-stats] заведение ${venue.venueId}: чеков не разобралось — ${broken}, записаны без стола и времени`,
      );
    if (failure !== undefined) throw failure;
    if (rows.length < ids.length) return;
  }
}
