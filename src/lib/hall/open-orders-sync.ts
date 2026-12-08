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
import { QuickRestoRateLimitError } from "@/lib/integrations/quickresto/request-queue";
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
import { authorizedClients, readPendingHistories, transferOrigin, type PendingNumber } from "./order-history";

const TAG = "[hall-open-orders]";

async function save(
  db: LooseDb, target: OpenOrdersTarget, rows: OpenOrderRow[], ok: boolean,
): Promise<{ changed: number; pending: PendingNumber[] }> {
  const { data, error } = await db.rpc("crm_open_orders_save", {
    p_account: target.accountId,
    p_venues: target.venues.map((v) => v.venueId),
    p_rows: rows,
    p_ok: ok,
  });
  if (error) throw new Error(error.message);
  const out = data as { changed?: number; pending?: PendingNumber[]; failed?: number } | null;
  // Сама причина — в логе базы: автопосадки и автозакрытие этих заведений стоят.
  if (out?.failed) console.error(`${TAG} аккаунт ${target.accountId}: разбор кассы не прошёл у заведений — ${out.failed}`);
  return { changed: Number(out?.changed ?? 0), pending: out?.pending ?? [] };
}

/** Вид сбоя для лога — без данных ответа. */
function failureKind(e: unknown): string {
  if (e instanceof SalesRateLimitError) return "429";
  if (e instanceof OpenOrdersReadError) return e.status ? `${e.kind} ${e.status}` : e.kind;
  return "ошибка";
}

/** После 429 бэк-офиса перечитывания (`again`) ждут: первые чтения нужны переносам. */
const rereadPausedUntil = new Map<string, number>();
const REREAD_PAUSE_MS = 5 * 60_000;
/** Бэк-офис не пустил: пауза, чтобы не стучаться с паролем на каждом опросе. */
const backOfficePausedUntil = new Map<string, number>();
const BACK_OFFICE_PAUSE_MS = 60_000;
/** Аккаунты, чьи истории читаются прямо сейчас. */
const historyBusy = new Set<string>();
const rateLimited = (e: unknown) => e instanceof SalesRateLimitError || e instanceof QuickRestoRateLimitError;
/** Историй за один опрос — не больше: остальные дочитает следующий. */
const HISTORY_PER_POLL = 5;

/**
 * Истории открытых заказов: откуда перенесён (509) — переезжают и гости; кого авторизовали
 * (515) — записываются в посадку. Новые — первыми, прочитанные база отдаёт снова по сроку.
 * Опрос столов этого не ждёт. Не прочиталась — попытка засчитывается: пять подряд, дальше раз в пять минут (511).
 * Ограничение частоты (429) и недоступный бэк-офис попыткой не считаются.
 */
async function readHistories(
  db: LooseDb, accountId: string, connection: Parameters<typeof openOrderHistorySource>[0], pending: PendingNumber[],
) {
  if ((backOfficePausedUntil.get(accountId) ?? 0) > Date.now()) return;
  if ((rereadPausedUntil.get(accountId) ?? 0) > Date.now()) pending = pending.filter((p) => !p.again);
  if (pending.length === 0 || historyBusy.has(accountId)) return;
  historyBusy.add(accountId);
  try {
    const outcome = await readPendingHistories({
      pending,
      limit: HISTORY_PER_POLL,
      open: () => openOrderHistorySource(connection, accountId),
      isRateLimit: rateLimited,
      warn: (text) => console.warn(`${TAG} аккаунт ${accountId}: ${text}`),
      record: async ({ venueId, number }, events) => {
        const { error } = await db.rpc("crm_open_orders_history", {
          p_account: accountId, p_venue: venueId, p_number: number,
          p_from: events ? transferOrigin(events, number) : null, p_ok: events !== null,
          p_clients: events ? authorizedClients(events) : null,
        });
        if (error) console.error(`${TAG} аккаунт ${accountId}: история заказа не записана: ${error.message}`);
      },
    });
    if (outcome === "limited") rereadPausedUntil.set(accountId, Date.now() + REREAD_PAUSE_MS);
    if (outcome === "unavailable") backOfficePausedUntil.set(accountId, Date.now() + BACK_OFFICE_PAUSE_MS);
  } finally {
    historyBusy.delete(accountId);
  }
}

/** Один аккаунт: подключение, запрос, решение «верим ли», запись. */
async function pollAccount(
  db: LooseDb, target: OpenOrdersTarget, deadline: number | undefined,
): Promise<{ changed: number; distrusted: boolean; error: boolean; failure?: string }> {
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
    const failure = failureKind(e);
    console.error(`${TAG} аккаунт ${target.accountId}: открытые заказы не прочитаны (${failure})`);
    await save(db, target, [], false);
    return { changed: 0, distrusted: false, error: true, failure };
  }
  const out = openOrdersOutcome(target, read);
  if (!out.ok) {
    console.warn(`${TAG} аккаунт ${target.accountId}: ответу не верим (${out.reason}, ${read.elapsedMs} мс)`);
    await save(db, target, [], false);
    return { changed: 0, distrusted: true, error: false };
  }
  if (out.ambiguous > 0)
    console.warn(`${TAG} аккаунт ${target.accountId}: столов Quick Resto, связанных в нескольких заведениях, — ${out.ambiguous}; их заказы пропущены`);
  const { changed, pending } = await save(db, target, out.rows, true);
  void readHistories(db, target.accountId, connection, pending).catch(() => console.warn(`${TAG} истории заказов не прочитаны`));
  return { changed, distrusted: false, error: false };
}

/** Один опрос всех аккаунтов (параллельно: у каждого своя очередь запросов Quick Resto). */
export async function pollOpenOrders(deadline?: number): Promise<{ accounts: number; changed: number; distrusted: number; errors: number; failure?: string }> {
  const db = asLooseDb(createAdminClient());
  const { data, error } = await db.rpc("crm_open_orders_targets");
  if (error) throw new Error(error.message);
  const targets = parseOpenOrdersTargets(data).filter((t) => t.venues.length > 0);
  const results = await Promise.allSettled(targets.map((t) => pollAccount(db, t, deadline)));
  const total: Awaited<ReturnType<typeof pollOpenOrders>> = { accounts: targets.length, changed: 0, distrusted: 0, errors: 0 };
  for (const r of results) {
    if (r.status === "rejected") {
      total.errors++;
      total.failure = "запись в базу";
      console.error(`${TAG} не удалось сохранить заказы:`, r.reason instanceof Error ? r.reason.message : "ошибка");
      continue;
    }
    total.changed += r.value.changed;
    if (r.value.distrusted) total.distrusted++;
    if (r.value.error) total.errors++;
    if (r.value.failure) total.failure = r.value.failure;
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
  return { changed: r.changed, errors: r.errors, failure: r.failure };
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
