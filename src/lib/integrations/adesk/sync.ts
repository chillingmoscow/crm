import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import { isStopping } from "@/lib/process-stopping";
import { moscowDay } from "@/lib/integrations/banks/normalize";
import { adeskReader, readAccounts, readOperationCount, readOperations, readRefs } from "./client";
import { AdeskError } from "./normalize";
import { fullDue, HISTORY_START, recentWindows, windowAt } from "./schedule";
import type { AdeskAccount, AdeskMirror } from "./types";

type Leased = AdeskMirror & { lease_token: string };
export type AdeskStepResult = {
  idle?: boolean;
  error?: string;
  /** Записанные изменения: новые, исправленные и пропавшие операции. */
  changed?: number;
  /** Проход дошёл до конца. false — полное чтение продолжит следующий тик. */
  done?: boolean;
  /** Сверка: null — остатки в Adesk менялись, пока мы читали. */
  matched?: boolean | null;
};

/** Время на чтение истории за один тик, от начала шага. */
export const ADESK_STEP_BUDGET_MS = 20_000;
/** Счета не назвали ни одной даты: историю всё равно читаем по месяцам, а не одним куском. */
const NO_FIRST_DAY = "2015-01-01";

const amounts = (list: AdeskAccount[]) => JSON.stringify(list.map((a) => [a.adesk_id, a.initial_amount, a.amount]).sort((a, b) => Number(a[0]) - Number(b[0])));

/**
 * Копия Adesk: захват → счета → свежие операции → история окнами → снова счета → сверка. Из Adesk только читаем;
 * операции учёта и остатки счетов здесь не меняются. Раз в сутки (и если остатки не сошлись)
 * история читается целиком: у Adesk нет ни дат правки, ни списка удалённого.
 */
export async function runAdeskMirrorStep({ accountId = null, force = false, pauseMs }: { accountId?: string | null; force?: boolean; pauseMs?: number } = {}): Promise<AdeskStepResult> {
  const token = process.env.ADESK_API_TOKEN;
  if (!token) return { idle: true };
  const started = Date.now();
  const db = asLooseDb(createAdminClient());
  const claim = await db.rpc("adesk_mirror_claim", { p_account: accountId, p_force: force });
  if (claim.error) throw new Error("Не удалось начать чтение Adesk.");
  const m = (claim.data as Leased[] | null)?.[0];
  if (!m) return { idle: true };
  const lease = { p_account: m.account_id, p_lease: m.lease_token };
  const save = async <T>(fn: string, args: Record<string, unknown> = {}): Promise<T> => {
    const r = await db.rpc(fn, { ...lease, ...args });
    if (r.error) {
      console.error(`[adesk] ${fn}:`, r.error.message);
      throw new AdeskError("Не удалось сохранить данные Adesk. Повторим через несколько минут.", "temporary", 3);
    }
    return r.data as T;
  };

  try {
    const get = adeskReader(token, pauseMs);
    const today = moscowDay();
    let changed = 0;
    const read = async (from: string, to: string, next: string | null) => {
      const write = async (confirmed: boolean) =>
        save<number>("adesk_mirror_window", { p_from: from, p_to: to, p_operations: await readOperations(get, from, to), p_full_next: next, p_confirmed: confirmed });
      // −1: пропало больше половины окна. Читаем ещё раз: так сбой ответа не станет удалением.
      const first = await write(false);
      changed += first === -1 ? await write(true) : first;
    };

    let position = m.full_next;
    if (!position && fullDue(m.full_read_at, new Date())) {
      await save("adesk_mirror_full");
      position = HISTORY_START;
    }
    const full = position !== null;
    const before = await readAccounts(get);
    if (!full || position === HISTORY_START) await save("adesk_mirror_refs", { p_refs: await readRefs(get) });
    // Свежее — первым и всегда: непонятная старая операция не должна останавливать новые.
    for (const w of recentWindows(today)) await read(w.from, w.to, null);

    if (position) {
      const days = before.flatMap((a) => [a.data.first_date, a.data.initial_date]).filter((d): d is string => typeof d === "string").sort();
      const firstDay = days[0] ?? NO_FIRST_DAY;
      // Последнее окно (всё после текущего месяца) уже прочитано вместе со свежим.
      for (let w = windowAt(position, firstDay, today); w.next; w = windowAt(w.next, firstDay, today)) {
        // Хотя бы одно окно за тик, даже если Adesk отвечает медленно: иначе чтение стояло бы на месте.
        const late = Date.now() - started > ADESK_STEP_BUDGET_MS && w.from !== windowAt(position, firstDay, today).from;
        if (isStopping() || late) {
          await save("adesk_mirror_release");
          return { changed, done: false };
        }
        await read(w.from, w.to, w.next);
      }
    }

    const total = await readOperationCount(get);
    const after = await readAccounts(get);
    const matched = await save<boolean | null>("adesk_mirror_finish", { p_accounts: after, p_total: total, p_full: full, p_quiet: amounts(before) === amounts(after) });
    return { changed, done: true, matched };
  } catch (e) {
    const known = e instanceof AdeskError ? e : new AdeskError("Не удалось прочитать Adesk. Повторим через несколько минут.", "temporary", 5);
    if (!(e instanceof AdeskError)) console.error("[adesk] сбой чтения:", e instanceof Error ? e.name : "неизвестно");
    const fail = await db.rpc("adesk_mirror_fail", { ...lease, p_error: known.message, p_kind: known.kind, p_retry_minutes: known.retryMinutes });
    if (fail.error) console.error("[adesk] запись сбоя:", fail.error.message);
    return { error: known.message };
  }
}
