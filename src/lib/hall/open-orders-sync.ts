import "server-only";

// Открытые заказы Quick Resto для «Резервов» (миграция 486): шаг каждого минутного тика
// /api/cron/sales-shifts (не полоса ротации). На каждый аккаунт из crm_open_orders_targets —
// один запрос front.openorders и одна запись crm_open_orders_save. Ответу, которому не верим
// (медленный, пустой после долгого ожидания, непонятный, сбой сети), состояние столов не
// меняет: p_ok=false. 429 — общая пауза подключения (sales_settings.provider_retry_at).
// Только чтение Quick Resto. В логи — только числа и наши тексты.

import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb, type LooseDb } from "@/lib/supabase/loose";
import { getConnection, openOrderHistorySource, OpenOrdersReadError, readOpenOrders } from "@/lib/sales/quickresto";
import { pauseProvider } from "@/lib/sales/provider-pause";
import { SalesRateLimitError } from "@/lib/sales/rate-limit";
import {
  createOpenOrdersGate,
  openOrdersOutcome,
  parseOpenOrdersTargets,
  runFirstOpenOrdersPoll,
  runSecondOpenOrdersPoll,
  type OpenOrderRow,
  type OpenOrdersTarget,
  type OpenOrdersTotal,
} from "./open-orders";
import { probeRows } from "./open-orders-probe";
import { backOrderIds, historyEvents, newestNumbers, transferredFrom } from "./order-history";

const TAG = "[hall-open-orders]";

async function save(db: LooseDb, target: OpenOrdersTarget, rows: OpenOrderRow[], ok: boolean): Promise<number> {
  const { data, error } = await db.rpc("crm_open_orders_save", {
    p_account: target.accountId,
    p_venues: target.venues.map((v) => v.venueId),
    p_rows: rows,
    p_ok: ok,
  });
  if (error) throw new Error(error.message);
  return Number((data as { changed?: number } | null)?.changed ?? 0);
}

/** Вид сбоя для лога — без данных ответа. */
function failureKind(e: unknown): string {
  if (e instanceof SalesRateLimitError) return "429";
  if (e instanceof OpenOrdersReadError) return e.status ? `${e.kind} ${e.status}` : e.kind;
  return "ошибка";
}

/** Номера, чью историю проба уже прочитала (в этом процессе). */
const historyProbed = new Set<string>();
let historyProbing = false;

/**
 * Временная проба: пускает ли Quick Resto учётную запись интеграции к истории заказа. Один
 * новый номер за опрос, сами тексты событий не пишутся. Опрос её не ждёт.
 */
async function probeHistory(db: LooseDb, accountId: string, connection: Parameters<typeof openOrderHistorySource>[0], raw: unknown) {
  const number = newestNumbers(raw).find((n) => !historyProbed.has(`${accountId}:${n}`));
  if (!number || historyProbing) return;
  historyProbing = true;
  historyProbed.add(`${accountId}:${number}`);
  let result: Record<string, unknown>;
  try {
    const source = openOrderHistorySource(connection, accountId);
    const id = backOrderIds(await source.orders())?.get(number);
    const events = id === undefined ? null : historyEvents(await source.history(id));
    result = events
      ? { ok: true, types: events.map((e) => e.type), from: transferredFrom(events, number) }
      : { ok: false, error: id === undefined ? "заказ не найден в бэк-офисе" : "ответ не понят" };
  } catch (e) {
    result = { ok: false, error: e instanceof Error ? e.message.slice(0, 200) : "ошибка" };
  }
  try {
    await db.rpc("crm_open_orders_probe", { p_account: accountId, p_rows: [{ history: number, ...result }] });
  } finally {
    historyProbing = false;
  }
}

/** Один аккаунт: подключение, запрос, решение «верим ли», запись. */
async function pollAccount(
  db: LooseDb, target: OpenOrdersTarget, deadline: number | undefined,
): Promise<{ changed: number; distrusted: boolean; error: boolean }> {
  let read: { raw: unknown; elapsedMs: number };
  let connection: Awaited<ReturnType<typeof getConnection>>;
  try {
    connection = await getConnection(target.accountId);
    // Подключение выключили между списком и запросом: в следующем тике заведение выбудет
    // из опроса, а его заказы снимет crm_open_orders_targets.
    if (!connection) return { changed: 0, distrusted: false, error: false };
    read = await readOpenOrders(connection, target.accountId, deadline);
  } catch (e) {
    // Очередь отпустила запрос слишком поздно для тика — это не сбой кассы: ничего не пишем.
    if (e instanceof OpenOrdersReadError && e.kind === "skipped") return { changed: 0, distrusted: false, error: false };
    if (e instanceof SalesRateLimitError) await pauseProvider(db, target.accountId, e.retryAfterMs, TAG);
    console.error(`${TAG} аккаунт ${target.accountId}: открытые заказы не прочитаны (${failureKind(e)})`);
    await save(db, target, [], false);
    return { changed: 0, distrusted: false, error: true };
  }
  const out = openOrdersOutcome(target, read);
  if (!out.ok) {
    console.warn(`${TAG} аккаунт ${target.accountId}: ответу не верим (${out.reason}, ${read.elapsedMs} мс)`);
    await save(db, target, [], false);
    return { changed: 0, distrusted: true, error: false };
  }
  if (out.ambiguous > 0)
    console.warn(`${TAG} аккаунт ${target.accountId}: столов Quick Resto, связанных в нескольких заведениях, — ${out.ambiguous}; их заказы пропущены`);
  const changed = await save(db, target, out.rows, true);
  // Временная проба (506): её сбой опросу не мешает.
  const probe = await db.rpc("crm_open_orders_probe", { p_account: target.accountId, p_rows: probeRows(read.raw) });
  if (probe.error) console.warn(`${TAG} проба не записана`);
  void probeHistory(db, target.accountId, connection, read.raw).catch(() => console.warn(`${TAG} проба истории не записана`));
  return { changed, distrusted: false, error: false };
}

/** Один опрос всех аккаунтов (параллельно: у каждого своя очередь запросов Quick Resto). */
export async function pollOpenOrders(deadline?: number): Promise<{ accounts: number; changed: number; distrusted: number; errors: number }> {
  const db = asLooseDb(createAdminClient());
  const { data, error } = await db.rpc("crm_open_orders_targets");
  if (error) throw new Error(error.message);
  const targets = parseOpenOrdersTargets(data).filter((t) => t.venues.length > 0);
  const results = await Promise.allSettled(targets.map((t) => pollAccount(db, t, deadline)));
  const total = { accounts: targets.length, changed: 0, distrusted: 0, errors: 0 };
  for (const r of results) {
    if (r.status === "rejected") {
      total.errors++;
      console.error(`${TAG} не удалось сохранить заказы:`, r.reason instanceof Error ? r.reason.message : "ошибка");
      continue;
    }
    total.changed += r.value.changed;
    if (r.value.distrusted) total.distrusted++;
    if (r.value.error) total.errors++;
  }
  return total;
}

/** Опросы этого процесса: начало последнего тика и опроса (см. `createOpenOrdersGate`). */
const gate = createOpenOrdersGate();

// Остановка процесса (SIGTERM): Next перед выходом ждёт задачи `after()`, а второй опрос спит до
// 30 с — пауза прерывается сразу, опроса нет (следующий процесс опросит сам). Обработчик Next
// на SIGTERM остаётся: этот только будит спящих.
let stopping = false;
const wakers = new Set<() => void>();
process.once("SIGTERM", () => {
  stopping = true;
  for (const wake of wakers) wake();
});
function stoppableSleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    if (stopping) return resolve();
    const done = () => {
      clearTimeout(timer);
      wakers.delete(done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    wakers.add(done);
  });
}

async function poll(deadline: number) {
  const r = await pollOpenOrders(deadline);
  return { changed: r.changed, errors: r.errors };
}

/** Первый опрос минутного тика — в запросе тика. Не бросает. */
export function runFirstOpenOrdersTick(o: { tickStarted: number; deadline: number }): Promise<OpenOrdersTotal> {
  return runFirstOpenOrdersPoll({ ...o, gate, poll });
}

/**
 * Второй опрос минутного тика — через 30 с от начала тика, уже после ответа тика (`after()`).
 * Пропускается, если за паузу начался новый тик или он не успеет до `deadline`. Не бросает.
 */
export async function runSecondOpenOrdersTick(o: { tickStarted: number; deadline: number }): Promise<OpenOrdersTotal> {
  const r = await runSecondOpenOrdersPoll({ ...o, gate, poll, sleep: stoppableSleep, stopped: () => stopping });
  if (r.errors > 0) console.error(`${TAG} второй опрос тика: ошибок ${r.errors}`);
  return r;
}
