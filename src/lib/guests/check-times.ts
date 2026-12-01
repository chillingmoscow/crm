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
export const TIMES_ROOM_MS = 3_000;
const BATCH = 50;
const RETRY_MS = 1_500;

type Db = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }> };
type Source = {
  detailOrNull: (id: number) => Promise<Record<string, unknown> | null>;
  guestGroups: () => Promise<unknown>;
};
type Counts = { checkTimes: number; checkTimesEmpty: number; checkTimesBroken: number };

async function rpc<T>(db: Db, fn: string, args: Record<string, unknown>) {
  const r = await db.rpc(fn, args);
  if (r.error) throw Error(r.error.message);
  return r.data as T;
}

/** Пачка чеков без стола и времени до конца хода. Ответ 500 (чека нет — или сбой
 * Quick Resto) повторяется один раз через 1,5 с; чек, оставшийся пустым, записывается
 * пустым только после проверки, что Quick Resto отвечает (иначе временный сбой навсегда
 * пометил бы чек прочитанным). Прочитанное записывается и при сбое (в том числе 429):
 * ошибка пробрасывается после записи. Чек с чужим id в ответе не записывается — его
 * прочтёт следующая пачка. */
export async function readCheckTimes(
  db: Db,
  source: Source,
  venue: { venueId: string },
  deadline: number,
  counts: Counts,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<void> {
  // Чеки с чужим id: за ход пропускаем, не читаем снова и не считаем дважды.
  const skipped = new Set<number>();
  while (Date.now() < deadline - TIMES_ROOM_MS) {
    const raw = await rpc<unknown>(db, "crm_guest_check_times_next", {
      p_venue: venue.venueId,
      p_limit: BATCH,
    });
    const ids = (Array.isArray(raw) ? raw : [])
      .map(Number)
      .filter((n) => Number.isSafeInteger(n) && n > 0);
    const fresh = ids.filter((id) => !skipped.has(id));
    if (!fresh.length) return;
    const rows: CheckTimes[] = [];
    const empties: CheckTimes[] = [];
    let failure: unknown;
    let broken = 0;
    let handled = 0;
    for (const id of fresh) {
      if (Date.now() >= deadline - TIMES_ROOM_MS) break;
      try {
        let check = await source.detailOrNull(id);
        if (check === null) {
          await sleep(RETRY_MS);
          check = await source.detailOrNull(id);
        }
        handled++;
        try {
          const row = parseCheckTimes(id, check);
          (check === null ? empties : rows).push(row);
        } catch {
          broken++;
          skipped.add(id);
        }
      } catch (e) {
        failure = e;
        break;
      }
    }
    let writeEmpties = false;
    if (empties.length && failure === undefined) {
      try {
        await source.guestGroups();
        writeEmpties = true;
      } catch (e) {
        failure = e;
      }
    }
    const toSave = writeEmpties ? [...rows, ...empties] : rows;
    if (toSave.length) {
      const saved = Number(
        await rpc<number>(db, "crm_guest_check_times_save", {
          p_venue: venue.venueId,
          p_rows: toSave,
        }),
      );
      const emptyCount = writeEmpties ? empties.length : 0;
      const total = Number.isFinite(saved) ? saved : toSave.length;
      counts.checkTimesEmpty += emptyCount;
      counts.checkTimes += Math.max(0, total - emptyCount);
    }
    counts.checkTimesBroken += broken;
    if (broken)
      console.error(
        `[guest-qr-stats] заведение ${venue.venueId}: чеков с чужим id в ответе — ${broken}, не записаны`,
      );
    if (failure !== undefined) throw failure;
    if (handled < fresh.length) return;
  }
}
