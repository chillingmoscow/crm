import "server-only";
import { randomBytes } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import { decryptSecret, encryptSecret } from "@/lib/integrations/crypto";
import { isStopping, stoppableSleep } from "@/lib/process-stopping";
import { loadBankDay, retryMinutes } from "./load-day";
import { BankError, moscowDay, shiftDay } from "./normalize";
import { changeSberSecret, fetchBankDay, refreshSber, verifySber } from "./providers";
import { DEEP_REREAD_DAYS } from "./schedule";
import type { BankConnection, BankCredentials } from "./types";

type LeasedConnection = BankConnection & { lease_token: string };
export type BankSyncResult = {
  idle?: boolean; error?: string; operations?: number;
  /** Проход дошёл до сегодняшнего дня впервые за сутки. */
  deep?: { id: string; since: string };
};

/**
 * Один день одного подключения: захват → чтение банка → запись дня одной транзакцией
 * (`bank_statement_commit`). Операции учёта и остатки счетов здесь не меняются.
 * `day` — перечитать один день отдельно: очередь и состояние подключения не меняются.
 */
export async function syncBankConnection({ id = null, force = false, day = null }: { id?: string | null; force?: boolean; day?: string | null } = {}): Promise<BankSyncResult> {
  const db = asLooseDb(createAdminClient());
  const claim = await db.rpc("bank_statement_claim", { p_id: id, p_force: force });
  if (claim.error) throw new Error("Не удалось запустить загрузку выписки.");
  const c = (claim.data as LeasedConnection[] | null)?.[0];
  if (!c) return { idle: true };
  try {
    const bank = await db.from<{ account_number: string | null; currency: string; deleted_at: string | null; legal_entity_id: string }>("bank_accounts")
      .select("account_number,currency,deleted_at,legal_entity_id").eq("account_id", c.account_id).eq("id", c.bank_account_id).single();
    if (bank.error) throw new BankError("Не удалось прочитать счёт. Загрузка повторится.", 0, null, "temporary");
    const account = bank.data;
    if (!account?.account_number || account.deleted_at || account.currency !== "RUB") throw new BankError("Счёт удалён, не рублёвый или без номера. Проверьте его в «Счетах и кассах».");
    const number = account.account_number;
    if (number !== c.account_number) throw new BankError("Номер счёта в «Счетах и кассах» изменился, выписка другого счёта сюда не загружается. Верните прежний номер или отключите счёт и подключите заново.");
    const loaded = await loadBankDay(c, {
      now: () => new Date(),
      credentials: () => JSON.parse(decryptSecret({ encrypted: c.credentials_encrypted, iv: c.credentials_iv, tag: c.credentials_tag })) as BankCredentials,
      refresh: refreshSber,
      storeCredentials: async (credentials, secretExpires) => {
        const e = encryptSecret(JSON.stringify(credentials));
        const r = await db.from<{ id: string }[]>("bank_statement_connections")
          .update({ credentials_encrypted: e.encrypted, credentials_iv: e.iv, credentials_tag: e.tag, secret_expires_on: secretExpires })
          .eq("id", c.id).eq("lease_token", c.lease_token).select("id");
        return !r.error && r.data?.length === 1;
      },
      newSecret: () => randomBytes(24).toString("hex"),
      changeSecret: async (credentials) => {
        try {
          return await changeSberSecret(credentials);
        } catch (e) {
          console.error("[bank-statements] смена Client secret:", e instanceof BankError ? `код ${e.status}, обращение ${e.requestId ?? "—"}` : "неизвестно");
          throw e;
        }
      },
      verify: async (credentials) => {
        if (c.provider !== "sber") return;
        const legal = await db.from<{ inn: string | null }>("legal_entities").select("inn").eq("account_id", c.account_id).eq("id", account.legal_entity_id).single();
        if (legal.error || !/^\d{10}$/.test(legal.data?.inn ?? "")) throw new BankError("Для проверки Сбера заполните ИНН юридического лица счёта.");
        await verifySber(credentials, number, legal.data!.inn!);
      },
      fetchDay: (credentials, day) => fetchBankDay(c.provider, credentials, number, day),
      commit: async (d) => {
        const r = await db.rpc("bank_statement_commit", {
          p_id: c.id, p_lease: c.lease_token, p_day: d.day, p_operations: d.operations, p_totals: d.totals, p_next_day: d.step?.next ?? null,
          p_balance: d.balance, p_balance_at: d.balanceAt, p_final: d.final, p_complete: d.step?.complete ?? false, p_deep: d.step?.deep ?? false,
        });
        if (r.error) {
          console.error("[bank-statements] запись дня:", r.error.message);
          throw new BankError("Не удалось сохранить выписку. Загрузка повторится.", 0, null, "temporary");
        }
      },
      skip: async (step) => {
        const r = await db.rpc("bank_statement_advance", { p_id: c.id, p_lease: c.lease_token, p_next_day: step.next, p_balance: null, p_balance_at: null, p_complete: step.complete, p_deep: step.deep });
        if (r.error) throw new BankError("Не удалось сохранить выписку. Загрузка повторится.", 0, null, "temporary");
      },
    }, day);
    return { operations: loaded.operations, ...(loaded.step?.deep ? { deep: { id: c.id, since: c.sync_from } } : {}) };
  } catch (e) {
    // Ни ответ банка, ни ключи в текст не попадают: у BankError тексты только наши.
    const bankError = e instanceof BankError ? e : new BankError("Не удалось загрузить выписку. Проверьте настройки подключения.");
    if (!(e instanceof BankError)) console.error("[bank-statements] сбой загрузки:", e instanceof Error ? e.name : "неизвестно");
    // Код обращения нужен поддержке банка, когда ответ непонятен. В остальных случаях что делать, ясно и без него.
    const text = `${bankError.message}${bankError.kind === "data" && bankError.requestId ? ` Код обращения: ${bankError.requestId}` : ""}`;
    const fail = await db.rpc("bank_statement_fail", { p_id: c.id, p_lease: c.lease_token, p_error: text, p_kind: day ? null : bankError.kind, p_retry_minutes: retryMinutes(bankError) });
    if (fail.error) console.error("[bank-statements] запись сбоя:", fail.error.message);
    return { error: text };
  }
}

/** Бюджет шага — от его собственного начала: ответ тика бывает почти в минуту. */
export const BANK_STEP_BUDGET_MS = 20_000;
/** Предел Сбера — 5 запросов в секунду, день — два-три запроса. */
const PAUSE_MS = 400;

/**
 * Шаг `/api/cron/sales-shifts` после ответа тика. Дни идут подряд, пока есть что читать:
 * история — десятки дней за тик, обычный проход — последние дни раз в 15 минут.
 */
export async function runBankStatementsStep(): Promise<{ days: number; operations: number; errors: number }> {
  const started = Date.now();
  const total = { days: 0, operations: 0, errors: 0 };
  const more = () => !isStopping() && Date.now() - started < BANK_STEP_BUDGET_MS;
  const count = (r: BankSyncResult) => {
    if (r.error) total.errors++;
    else { total.days++; total.operations += r.operations ?? 0; }
  };
  while (more()) {
    const r = await syncBankConnection();
    if (r.idle) break;
    count(r);
    if (r.deep) await rereadProblemDays(r.deep, more, count);
    await stoppableSleep(PAUSE_MS);
  }
  return total;
}

/**
 * Не сошедшиеся дни старше глубокого прохода: раз в сутки спрашиваем их снова, вдруг банк исправил.
 * Давно не читанные — первыми: не уместились в бюджет — дойдёт очередь завтра.
 */
async function rereadProblemDays({ id, since }: { id: string; since: string }, more: () => boolean, count: (r: BankSyncResult) => void) {
  const days = await asLooseDb(createAdminClient()).from<{ day: string }[]>("bank_statement_days").select("day").eq("connection_id", id)
    .not("problem", "is", null).gte("day", since).lt("day", shiftDay(moscowDay(), -DEEP_REREAD_DAYS)).order("read_at").limit(50);
  if (days.error) return void console.error("[bank-statements] дни с расхождением:", days.error.message);
  for (const { day } of days.data ?? []) {
    await stoppableSleep(PAUSE_MS);
    if (!more()) return;
    const r = await syncBankConnection({ id, force: true, day });
    if (r.idle) return;
    count(r);
  }
}
