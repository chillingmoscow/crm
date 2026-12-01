import "server-only";

// Открытые заказы Quick Resto для «Резервов» (миграция 485): шаг каждого минутного тика
// /api/cron/sales-shifts (не полоса ротации). На каждый аккаунт из crm_open_orders_targets —
// один запрос front.openorders и одна запись crm_open_orders_save. Ответу, которому не верим
// (медленный, пустой после долгого ожидания, непонятный, сбой сети), состояние столов не
// меняет: p_ok=false. 429 — общая пауза подключения (sales_settings.provider_retry_at).
// Только чтение Quick Resto. В логи — только числа и наши тексты.

import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb, type LooseDb } from "@/lib/supabase/loose";
import { getConnection, readOpenOrders } from "@/lib/sales/quickresto";
import { pauseProvider } from "@/lib/sales/provider-pause";
import { SalesRateLimitError } from "@/lib/sales/rate-limit";
import {
  openOrdersOutcome,
  parseOpenOrdersTargets,
  runOpenOrdersTicks,
  type OpenOrderRow,
  type OpenOrdersTarget,
} from "./open-orders";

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

/** Один аккаунт: запрос, решение «верим ли», запись. */
async function pollAccount(db: LooseDb, target: OpenOrdersTarget): Promise<{ changed: number; distrusted: boolean; error: boolean }> {
  const connection = await getConnection(target.accountId);
  // Подключение отключили между списком и запросом — пропускаем до следующего тика.
  if (!connection) return { changed: 0, distrusted: false, error: false };
  let read: { raw: unknown; elapsedMs: number };
  try {
    read = await readOpenOrders(connection, target.accountId);
  } catch (e) {
    if (e instanceof SalesRateLimitError) await pauseProvider(db, target.accountId, e.retryAfterMs, TAG);
    else console.error(`${TAG} аккаунт ${target.accountId}: Quick Resto не ответил`);
    await save(db, target, [], false);
    return { changed: 0, distrusted: false, error: true };
  }
  const out = openOrdersOutcome(target, read);
  if (!out.ok) {
    console.warn(`${TAG} аккаунт ${target.accountId}: ответу не верим (${out.reason}, ${read.elapsedMs} мс)`);
    await save(db, target, [], false);
    return { changed: 0, distrusted: true, error: false };
  }
  return { changed: await save(db, target, out.rows, true), distrusted: false, error: false };
}

/** Один опрос всех аккаунтов (параллельно: у каждого своя очередь запросов Quick Resto). */
export async function pollOpenOrders(): Promise<{ accounts: number; changed: number; distrusted: number; errors: number }> {
  const db = asLooseDb(createAdminClient());
  const { data, error } = await db.rpc("crm_open_orders_targets");
  if (error) throw new Error(error.message);
  const targets = parseOpenOrdersTargets(data).filter((t) => t.venues.length > 0);
  const results = await Promise.allSettled(targets.map((t) => pollAccount(db, t)));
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

/**
 * Опросы минутного тика: сразу и через `secondAfterMs` (30 с), если второй успеет до
 * `deadline`. Не бросает.
 */
export async function runOpenOrdersTick(o: { deadline: number; secondAfterMs?: number }): Promise<{ polls: number; changed: number; errors: number }> {
  return runOpenOrdersTicks({
    deadline: o.deadline,
    secondAfterMs: o.secondAfterMs,
    poll: async () => {
      const r = await pollOpenOrders();
      return { changed: r.changed, errors: r.errors };
    },
  });
}
