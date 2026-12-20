// Дочитывание стола и времени чеков истории гостей (полоса 11, третий шаг): чек из
// переноса истории продаж (sales_sync_receipts) приходит без стола и времени, их отдаёт
// только полный чек Quick Resto. Только чтение Quick Resto. Разбор — как `normalizeDetail`
// в sales/calculate.ts.

import { qrTime, qrTimeFormatKnown } from "../sales/calculate.ts";

export type CheckTimes = {
  orderId: number;
  openedAt: string | null;
  closedAt: string | null;
  tableId: number | null;
  tableTitle: string | null;
};

/** Время чека есть, но его вид незнаком (ни мс, ни ISO с поясом): сбой чтения, а не «чек
 * пустой» — ход останавливается, чек остаётся в очереди (иначе вся очередь истории сгорела
 * бы без времени). В тексте — номер чека Quick Resto, чтобы найти голову очереди. Живая
 * проверка 01.12.2026: строки вида "2026-11-30T23:59:47.000Z". */
export class CheckTimeFormatError extends Error {
  orderId: number;
  constructor(orderId: number) {
    super(`Не разобрать время чека Quick Resto ${orderId}`);
    this.orderId = orderId;
    this.name = "CheckTimeFormatError";
  }
}

/** Знакомый вид с неправдоподобным значением (0, 1970, далёкое будущее) — пусто, не сбой. */
function checkTime(value: unknown, orderId: number): string | null {
  if (value == null || value === "") return null;
  if (!qrTimeFormatKnown(value)) throw new CheckTimeFormatError(orderId);
  return qrTime(value);
}

/** Полный чек Quick Resto → стол и время. `null` (чека нет в Quick Resto) — всё пусто.
 * Чужой id — исключение; время незнакомого вида — `CheckTimeFormatError`. */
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
    openedAt: checkTime(d.tableOrderCreateTime, orderId),
    closedAt: checkTime(d.createDate, orderId),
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
type Counts = {
  checkTimes: number;
  checkTimesEmpty: number;
  checkTimesBroken: number;
  checkTimesFailed: number;
};
type Options = {
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** 429 Quick Resto: ход останавливается (общая пауза ставится выше). */
  isRateLimit?: (e: unknown) => boolean;
};
const defaultRateLimit = (e: unknown) =>
  /\b429\b/.test(e instanceof Error ? e.message : String(e));

async function rpc<T>(db: Db, fn: string, args: Record<string, unknown>) {
  const r = await db.rpc(fn, args);
  if (r.error) throw Error(r.error.message);
  return r.data as T;
}

/** Пачка чеков без стола и времени до конца хода. Ответ 500 (чека нет — или сбой
 * Quick Resto) повторяется один раз через 1,5 с; чек, оставшийся пустым, записывается
 * пустым только после проверки, что Quick Resto отвечает (иначе общий сбой пометил бы
 * чеки прочитанными). Пустые через неделю встают в конец очереди снова (база). Чек с
 * чужим id и чек, чтение которого упало не по 429 (таймаут, 400, битый ответ), — как
 * «чека нет»: иначе один такой чек навсегда стоял бы в голове очереди. 429 и время
 * незнакомого вида останавливают пачку: прочитанное до них записывается (пустые — нет),
 * ошибка пробрасывается после записи. */
export async function readCheckTimes(
  db: Db,
  source: Source,
  venue: { venueId: string },
  deadline: number,
  counts: Counts,
  options: Options = {},
): Promise<void> {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options.now ?? Date.now;
  const isRateLimit = options.isRateLimit ?? defaultRateLimit;
  while (now() < deadline - TIMES_ROOM_MS) {
    const raw = await rpc<unknown>(db, "crm_guest_check_times_next", {
      p_venue: venue.venueId,
      p_limit: BATCH,
    });
    const ids = (Array.isArray(raw) ? raw : [])
      .map(Number)
      .filter((n) => Number.isSafeInteger(n) && n > 0);
    if (!ids.length) return;
    const rows: CheckTimes[] = [];
    const empties: CheckTimes[] = [];
    let failure: unknown;
    let broken = 0;
    let failed = 0;
    let firstFailure = "";
    let handled = 0;
    for (const id of ids) {
      if (now() >= deadline - TIMES_ROOM_MS) break;
      let check: Record<string, unknown> | null;
      try {
        check = await source.detailOrNull(id);
        if (check === null) {
          await sleep(RETRY_MS);
          check = await source.detailOrNull(id);
        }
      } catch (e) {
        if (isRateLimit(e)) {
          failure = e;
          break;
        }
        // Сбой чтения одного чека — как «чека нет», под той же проверкой связи.
        handled++;
        failed++;
        firstFailure ||= e instanceof Error ? e.message : String(e);
        empties.push(parseCheckTimes(id, null));
        continue;
      }
      handled++;
      try {
        const row = parseCheckTimes(id, check);
        (check === null ? empties : rows).push(row);
      } catch (e) {
        if (e instanceof CheckTimeFormatError) {
          failure = e;
          break;
        }
        // Чужой id — устойчивая аномалия, как «чека нет»: пустая строка, под той же проверкой связи.
        broken++;
        empties.push(parseCheckTimes(id, null));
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
    counts.checkTimesFailed += failed;
    if (broken)
      console.error(
        `[guest-qr-stats] заведение ${venue.venueId}: чеков с чужим id в ответе — ${broken}, обработаны как пустые`,
      );
    if (failed)
      console.error(
        `[guest-qr-stats] заведение ${venue.venueId}: чеков с ошибкой чтения — ${failed}, обработаны как пустые (${firstFailure})`,
      );
    if (failure !== undefined) throw failure;
    if (handled < ids.length) return;
  }
}
