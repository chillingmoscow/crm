"use server";

import { z } from "zod";

import { connectionPassword, getConnection } from "@/app/(dashboard)/inventory/actions-shared";
import { errorText } from "@/lib/actions/error-text";
import { actionResult } from "@/lib/actions/result";
import { listPaymentAccounts } from "@/lib/integrations/quickresto/client";
import { actWhen } from "@/lib/stock/acts/form";
import { qrErrorText, withActLock } from "@/lib/stock/acts/ports";
import { createSupplyPaymentDeps, paidFromJson, pendingFromJson, type PaidJson } from "@/lib/stock/acts/runtime";
import { actScope, canPost, type ActScope } from "@/lib/stock/acts/scope";
import {
  markSupplyPayment,
  paidAtFor,
  paymentDateIssue,
  samePayment,
  settleSupplyPayment,
  UNPAID,
  type PaymentDeps,
  type PaymentTarget,
  type SupplyPaid,
} from "@/lib/stock/acts/supply-payment";
import { syncPaymentAccounts } from "@/lib/stock/acts/supply-sync";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";

const uuid = z.string().uuid();

type TargetJson = PaidJson & {
  qrId: number | null;
  actId: string | null;
  amountCents: number;
  processed: boolean;
  pending: PaidJson | null;
  lastPaidDate: string | null;
  defaultAccountId: number | null;
  timezone: string;
  seen: string;
};
type Account = { id: number; title: string };

async function readTarget(s: ActScope, rowId: string): Promise<TargetJson> {
  const r = await s.db.rpc("stock_supply_payment_target", { p_venue: s.venueId, p_row: rowId });
  if (r.error) throw new Error(errorText(r.error, "Не удалось открыть оплату накладной"));
  return r.data as TargetJson;
}

async function open(venueId: string, rowId: string) {
  const s = await actScope(venueId);
  if (!canPost(s, "supply")) throw new Error("Нет права отмечать оплату накладных");
  uuid.parse(rowId);
  const json = await readTarget(s, rowId);
  if (!json.qrId || !json.processed) throw new Error("Отметить оплату можно только у проведённой накладной");
  const qrId = Number(json.qrId);
  const target: PaymentTarget = { qrId, known: paidFromJson(json), pending: pendingFromJson(json.pending) };
  const deps = await createSupplyPaymentDeps({
    accountId: s.accountId,
    venueId: s.venueId,
    userDb: s.db,
    userId: s.user.id,
    rowId,
    qrId,
    seen: json.seen,
    timezone: json.timezone,
  });
  return { s, json, target, deps };
}

/** Одна операция над накладной за раз: отметка и отмена проведения не должны встретиться. */
const locked = <T>(json: TargetJson, run: () => Promise<T>) => withActLock(json.actId ?? `supply:${json.qrId}`, run);

async function readAccounts(s: ActScope): Promise<Account[]> {
  const read = async () => {
    const r = await s.db
      .from<Array<{ external_id: number | string; title: string }>>("stock_payment_accounts")
      .select("external_id,title")
      .eq("account_id", s.accountId)
      .eq("deleted", false)
      .order("title");
    if (r.error) throw new Error("Не удалось загрузить счета оплаты");
    return (r.data ?? []).map((x) => ({ id: Number(x.external_id), title: x.title }));
  };
  const known = await read();
  if (known.length > 0) return known;
  // Синхронизация счета ещё не приносила: берём их сейчас.
  const connection = await getConnection(s.accountId);
  if (!connection) return [];
  const auth = { layerName: connection.login, login: connection.login, password: connectionPassword(connection) };
  await syncPaymentAccounts(asLooseDb(createAdminClient()), { accountId: s.accountId, accounts: await listPaymentAccounts(auth) });
  return read();
}

export type SupplyPaymentInfo = {
  state: "paid" | "unpaid" | "checking";
  paidDate: string | null;
  accountTitle: string | null;
  /** Оплату уже отмечали и сняли. */
  lastPaidDate: string | null;
  accounts: Account[];
  defaultAccountId: number | null;
  /** День заведения. */
  today: string;
  /** Список отстал: отметку поставили или сняли в Quick Resto. */
  changed: boolean;
};
export type SupplyMarkResult = {
  state: "done" | "checking";
  paid: boolean;
  /** Почему исход неизвестен. */
  reason?: string;
};

const dayOf = (paid: SupplyPaid, timezone: string) => (paid.paidAt === null ? null : actWhen(paid.paidAt, timezone).date);

/** Что с оплатой накладной сейчас: читаем Quick Resto и заодно поправляем свою копию. */
export async function loadSupplyPayment(venueId: string, rowId: string) {
  return actionResult(async (): Promise<SupplyPaymentInfo> => {
    const { s, json, target, deps } = await open(venueId, rowId);
    const [outcome, accounts] = await Promise.all([
      locked(json, () => settleSupplyPayment(deps, target)).catch((error) => {
        throw new Error(qrErrorText(error));
      }),
      readAccounts(s),
    ]);
    const done = outcome.state === "done";
    const changed = done && (target.pending !== null || !samePayment(target.known, outcome.paid, json.timezone));
    const fresh = changed ? await readTarget(s, rowId) : json;
    return {
      state: !done ? "checking" : outcome.paid.paid ? "paid" : "unpaid",
      paidDate: dayOf(outcome.paid, json.timezone),
      accountTitle: outcome.paid.accountTitle,
      lastPaidDate: fresh.lastPaidDate,
      accounts,
      defaultAccountId: fresh.defaultAccountId ?? (accounts.length === 1 ? accounts[0].id : null),
      today: actWhen(Date.now(), json.timezone).date,
      changed,
    };
  }, "Quick Resto не ответил. Попробуйте ещё раз");
}

async function mark(deps: PaymentDeps, json: TargetJson, target: PaymentTarget, wanted: SupplyPaid): Promise<SupplyMarkResult> {
  const r = await locked(json, () => markSupplyPayment(deps, target, wanted));
  // Человек увидит причину один раз, а разбирать сбой будем по журналу сервера.
  if (r.reason) console.error(`[supplies] отметка оплаты ${target.qrId} не подтверждена:`, r.reason);
  return { state: r.state, paid: wanted.paid, reason: r.reason };
}

/** Отметить накладную оплаченной: счёт Quick Resto и день оплаты. */
export async function markSupplyPaid(input: { venueId: string; rowId: string; accountId: number; date: string }) {
  return actionResult(async () => {
    const accountId = z.number().int().positive().parse(input.accountId);
    const { s, json, target, deps } = await open(input.venueId, input.rowId);
    const wrong = paymentDateIssue(input.date, actWhen(Date.now(), json.timezone).date);
    const paidAt = paidAtFor(input.date, json.timezone, Date.now());
    if (wrong || paidAt === null) throw new Error(wrong ?? "Укажите дату оплаты");
    const account = (await readAccounts(s)).find((a) => a.id === accountId);
    if (!account) throw new Error("Этого счёта больше нет в Quick Resto. Выберите другой");
    return mark(deps, json, target, { paid: true, paidAt, accountId, accountTitle: account.title });
  }, "Не удалось отметить оплату");
}

/** Снять отметку об оплате. */
export async function unmarkSupplyPaid(input: { venueId: string; rowId: string }) {
  return actionResult(async () => {
    const { json, target, deps } = await open(input.venueId, input.rowId);
    return mark(deps, json, target, UNPAID);
  }, "Не удалось снять отметку об оплате");
}
