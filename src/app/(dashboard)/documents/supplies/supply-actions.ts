"use server";

import { z } from "zod";

import { connectionPassword, getConnection } from "@/app/(dashboard)/inventory/actions-shared";
import { errorText } from "@/lib/actions/error-text";
import { actionResult } from "@/lib/actions/result";
import { listProviders, listVatRates } from "@/lib/integrations/quickresto/client";
import { MAX_PHOTOS, whenIssue, whenToMs } from "@/lib/stock/acts/form";
import { createStockActDeps } from "@/lib/stock/acts/runtime";
import { actScope, canCreate, canPost, venueTimezone, type ActScope } from "@/lib/stock/acts/scope";
import { isSupplyPaidInQr, sendStockAct } from "@/lib/stock/acts/send";
import { SUPPLY_PAID_ERROR } from "@/lib/stock/acts/supply-doc";
import { MAX_SUPPLY_LINES, MAX_SUPPLY_NUMBER, type SupplyFormOptions } from "@/lib/stock/acts/supply-form";
import { syncSupplyDirectories } from "@/lib/stock/acts/supply-sync";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import { asLooseDb } from "@/lib/supabase/loose";

const uuid = z.string().uuid();

function requireSupplies(s: ActScope) {
  if (!canCreate(s, "supply") && !canPost(s, "supply")) throw new Error("Нет доступа к накладным");
}

async function formOptions(s: ActScope): Promise<SupplyFormOptions> {
  const [suppliers, rates, stores, rules, hints, timezone] = await Promise.all([
    fetchAllRows<{ external_id: string; title: string }>(() =>
      s.db
        .from<Array<{ external_id: string; title: string }>>("stock_suppliers")
        .select("external_id,title")
        .eq("account_id", s.accountId)
        .eq("deleted", false)
        .order("title")
        .order("external_id"),
    ),
    s.db
      .from<Array<{ value: number | string }>>("stock_vat_rates")
      .select("value")
      .eq("account_id", s.accountId)
      .eq("deleted", false)
      .order("value"),
    // Склады открыты не всем, кто вносит накладные: право уже проверено, наружу — только названия.
    asLooseDb(createAdminClient())
      .from<Array<{ external_id: string; title: string | null }>>("stores")
      .select("external_id,title")
      .eq("account_id", s.accountId)
      .eq("local_venue_id", s.venueId)
      .is("archived_at", null)
      .order("title"),
    s.db
      .from<{ default_store_external_id: number | string | null }>("stock_store_rules")
      .select("default_store_external_id")
      .eq("venue_id", s.venueId)
      .maybeSingle(),
    s.db.rpc("stock_supply_hints", { p_venue: s.venueId }),
    venueTimezone(),
  ]);
  if (rates.error || stores.error || rules.error || hints.error) throw new Error("Не удалось загрузить настройки накладной");
  const known = (hints.data ?? []) as Array<{
    supplierExternalId: string;
    storeExternalId: number | null;
    vatRate: number | null;
  }>;
  const order = new Map(known.map((h, i) => [h.supplierExternalId, i]));
  const byTitle = new Intl.Collator("ru").compare;
  return {
    suppliers: suppliers
      .map((x) => ({ externalId: x.external_id, title: x.title, recent: order.has(x.external_id) }))
      .sort(
        (a, b) =>
          (order.get(a.externalId) ?? known.length) - (order.get(b.externalId) ?? known.length) || byTitle(a.title, b.title),
      ),
    stores: (stores.data ?? []).map((x) => ({ externalId: Number(x.external_id), title: x.title ?? "Склад" })),
    rates: [...new Set((rates.data ?? []).map((x) => Number(x.value)))],
    defaults: Object.fromEntries(
      known.map((h) => [h.supplierExternalId, { storeExternalId: h.storeExternalId, vatRate: h.vatRate }]),
    ),
    defaultStoreId: rules.data?.default_store_external_id == null ? null : Number(rules.data.default_store_external_id),
    canPost: canPost(s, "supply"),
    timezone,
  };
}

/** Поставщики, склады, ставки НДС и что было в прошлых накладных — для формы. */
export async function loadSupplyFormOptions(venueId: string) {
  return actionResult(async () => {
    const s = await actScope(venueId);
    requireSupplies(s);
    return formOptions(s);
  }, "Не удалось загрузить настройки накладной");
}

/** Перечитать поставщиков и ставки из Quick Resto: поставщика только что завели там. */
export async function refreshSupplyDirectories(venueId: string) {
  return actionResult(async () => {
    const s = await actScope(venueId);
    requireSupplies(s);
    const connection = await getConnection(s.accountId);
    if (!connection) throw new Error("Подключение к Quick Resto не настроено");
    const auth = { layerName: connection.login, login: connection.login, password: connectionPassword(connection) };
    const [providers, vatRates] = await Promise.all([listProviders(auth), listVatRates(auth)]);
    await syncSupplyDirectories(asLooseDb(createAdminClient()), { accountId: s.accountId, providers, vatRates });
    return formOptions(s);
  }, "Quick Resto не ответил. Попробуйте обновить список ещё раз");
}

/** Номер уже встречался за последние 30 дней: у кого и когда. */
export async function findSupplyNumber(venueId: string, number: string, exceptActId: string | null) {
  return actionResult(async () => {
    const s = await actScope(venueId);
    requireSupplies(s);
    const r = await s.db.rpc("stock_supply_number_seen", {
      p_venue: s.venueId,
      p_number: z.string().max(MAX_SUPPLY_NUMBER).parse(number.trim()),
      p_except: uuid.nullable().parse(exceptActId),
    });
    if (r.error) throw new Error(errorText(r.error, "Не удалось проверить номер"));
    return r.data as { supplierName: string | null; at: string } | null;
  }, "Не удалось проверить номер");
}

const saveSchema = z.object({
  venueId: uuid,
  actId: uuid.nullable(),
  revision: z.number().int().min(1).nullable(),
  requestKey: uuid,
  supplierId: z.string().min(1).max(50),
  /** «» — «Без номера»: номер даст Quick Resto. */
  number: z.string().max(MAX_SUPPLY_NUMBER),
  storeId: z.number().int(),
  /** Дата и время по поясу заведения; null — сейчас, а у правки — прежние. */
  when: z.object({ date: z.string(), time: z.string() }).nullable(),
  comment: z.string().max(1000).nullable(),
  photoFileIds: z.array(uuid).max(MAX_PHOTOS),
  lines: z
    .array(
      z.object({
        productId: uuid,
        quantity: z.number().positive().max(10_000),
        amountCents: z.number().int().min(0),
        vatRate: z.number().min(0).max(100),
      }),
    )
    .min(1)
    .max(MAX_SUPPLY_LINES),
});
export type SaveSupplyInput = z.input<typeof saveSchema>;
export type SavedSupply = {
  id: string;
  revision: number;
  status: string;
  repeated: boolean;
  /** Повтор с поправленным вводом: записан прежний, правку ещё надо сохранить. */
  changed: boolean;
  /** Почему Quick Resto не принял накладную; null — принял. */
  error: string | null;
};

/**
 * Сохранить накладную и отправить её черновиком в Quick Resto. Ответ отдаётся и когда отправка не
 * удалась: накладная у нас сохранена, дошлёт фоновый шаг или человек.
 */
export async function saveSupplyAct(input: SaveSupplyInput) {
  return actionResult(async (): Promise<SavedSupply> => {
    const value = saveSchema.parse(input);
    const s = await actScope(value.venueId);
    requireSupplies(s);
    const timezone = await venueTimezone();
    const wrong = whenIssue(value.when, timezone, Date.now());
    if (wrong) throw new Error(wrong.replace("Дата акта", "Дата накладной"));
    const occurredAt = value.when && whenToMs(value.when, timezone);
    if (value.actId) {
      const deps = await createStockActDeps({ accountId: s.accountId, venueId: s.venueId, userDb: s.db, userId: s.user.id }).catch(() => null);
      if (deps && (await isSupplyPaidInQr(deps, value.actId))) throw new Error(SUPPLY_PAID_ERROR);
    }
    const saved = await s.db.rpc("stock_supply_save", {
      p_venue: s.venueId,
      p_act: value.actId,
      p_revision: value.actId ? value.revision : 0,
      p_request_key: value.requestKey,
      p_supplier: value.supplierId,
      p_number: value.number.trim(),
      p_store: value.storeId,
      p_comment: value.comment,
      p_lines: value.lines,
      p_photos: value.photoFileIds,
      p_occurred_at: occurredAt === null ? null : new Date(occurredAt).toISOString(),
    });
    if (saved.error) throw new Error(errorText(saved.error, "Не удалось сохранить накладную"));
    const act = saved.data as { id: string; revision: number; status: string; repeated: boolean; changed?: boolean };
    const answer = { id: act.id, revision: act.revision, repeated: act.repeated === true, changed: act.changed === true };
    // Записан прежний ввод: форма продолжит как правка, она и отправит верную накладную.
    if (answer.changed) return { ...answer, status: act.status, error: null };
    try {
      const deps = await createStockActDeps({ accountId: s.accountId, venueId: s.venueId, userDb: s.db, userId: s.user.id });
      // Повтор по уже отправленной накладной в Quick Resto не ходит.
      const sent = await sendStockAct(deps, act.id);
      return { ...answer, status: sent.status, error: sent.error ?? null };
    } catch (error) {
      console.error("[supplies] отправка в Quick Resto не удалась", error);
      const now = await s.db.from<{ status: string }>("stock_acts").select("status").eq("id", act.id).maybeSingle();
      return { ...answer, status: now.data?.status ?? "send_failed", error: null };
    }
  }, "Не удалось сохранить накладную");
}
