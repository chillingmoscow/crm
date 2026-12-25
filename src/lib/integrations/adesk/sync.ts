import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import { isStopping } from "@/lib/process-stopping";
import { moscowDay } from "@/lib/integrations/banks/normalize";
import { adeskReader, readAccounts, readOperationCount, readOperations, readRefs, readRequisites } from "./client";
import { AdeskError } from "./normalize";
import { fullDue, HISTORY_START, recentWindows, windowAt } from "./schedule";
import type { AdeskAccount, AdeskMirror, AdeskRequisites, AdeskRequisitesFailed } from "./types";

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
/** Время на реквизиты новых контрагентов: по запросу на каждого, остальные — в следующий проход. */
export const ADESK_REQUISITES_BUDGET_MS = 20_000;
const REQUISITES_REREAD_MS = 7 * 86_400_000;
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

    // До чтения остатков, чтобы не растягивать время между двумя их снимками. Пока история читается целиком — ждёт.
    const readNewRequisites = async () => {
      // Сначала не читанные ни разу, неудачные — последними. Пустые перечитываем раз в неделю: ИНН могли дописать.
      const stale = new Date(Date.now() - REQUISITES_REREAD_MS).toISOString();
      const waiting = await db.from<{ adesk_id: number }[]>("adesk_refs").select("adesk_id").eq("account_id", m.account_id).eq("kind", "contractor").is("removed_at", null)
        .or(`requisites_at.is.null,and(inn.is.null,requisites_at.lt.${stale})`).order("requisites_tries").order("requisites_at", { nullsFirst: true }).order("adesk_id").limit(200);
      if (waiting.error) throw new AdeskError("Не удалось прочитать копию Adesk. Повторим через несколько минут.", "temporary", 3);
      const rows: (AdeskRequisites | AdeskRequisitesFailed)[] = [], from = Date.now();
      let stop: AdeskError | null = null, keyWorks = false;
      for (const { adesk_id } of waiting.data ?? []) {
        if (isStopping() || Date.now() - from > ADESK_REQUISITES_BUDGET_MS) break;
        try {
          rows.push(await readRequisites(get, adesk_id));
        } catch (e) {
          // Реквизиты нужны только для подсказок и операции не останавливают. Кроме просьбы подождать и отказа
          // в самом ключе: они про все запросы. Закрыты одни реквизиты — это неудачная попытка, а не вечное ожидание.
          if (!(e instanceof AdeskError)) throw e;
          if (e.tooMany) stop = e;
          else if (e.kind === "access" && !keyWorks) await readAccounts(get).then(() => { keyWorks = true; }, (x) => { stop = x as AdeskError; });
          if (stop) break;
          rows.push({ adesk_id, failed: true });
          if (e.kind === "temporary") break;
        }
      }
      if (rows.length) await save("adesk_mirror_requisites", { p_rows: rows });
      if (stop) throw stop;
    };

    let position = m.full_next;
    if (!position && fullDue(m.full_read_at, new Date())) {
      await save("adesk_mirror_full");
      position = HISTORY_START;
    }
    const full = position !== null;
    if (!full) await readNewRequisites();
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
