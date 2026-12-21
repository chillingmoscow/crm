"use server";

import { revalidatePath } from "next/cache";

import { actionResult, type ActionResult } from "@/lib/actions/result";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import { categoryOf, parseProcessingTemplates, type ProcessingTemplate } from "@/lib/stock/acts/processing";
import { asLooseDb } from "@/lib/supabase/loose";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Json } from "@/types/database";
import { createClient, getCachedActiveAccountId, getCachedUser } from "@/lib/supabase/server";

export type StockActsStore = { externalId: number; title: string };
export type StockActsGroup = { id: string; name: string; parentId: string | null };
export type StockActsReason = { externalId: number; title: string; hidden: boolean; photoRequired: boolean };
export type StockActsCategoryRule = { groupId: string; storeExternalId: number };
/** Правило из базы; invalid — категория удалена из каталога или склад ушёл в архив. */
export type StockActsRuleRead = StockActsCategoryRule & { invalid: boolean };

export type StockActsSettings = {
  stores: StockActsStore[];
  groups: StockActsGroup[];
  reasons: StockActsReason[];
  defaultStore: number | null;
  categoryRules: StockActsRuleRead[];
};

const NO_RIGHTS = "Нет права менять настройки заведения";

export type ProcessingSettings = {
  stores: StockActsStore[];
  /** Ингредиенты каталога — для позиции результата. */
  products: Array<{ id: string; name: string; unitName: string | null }>;
  /** Начала названий до « / » и сколько позиций в каждом. */
  categories: Array<{ name: string; count: number }>;
  templates: ProcessingTemplate[];
};

/** Аккаунт того, кто управляет этим заведением; иначе — отказ. */
async function requireManager(venueId: string): Promise<string> {
  const [user, accountId] = await Promise.all([getCachedUser(), getCachedActiveAccountId()]);
  if (!user || !accountId) throw new Error("Не авторизован");
  const supabase = await createClient();
  const { data: can } = await supabase.rpc("has_venue_permission", {
    p_venue_id: venueId,
    p_permission_code: "org.manage_venues",
  });
  if (can !== true) throw new Error(NO_RIGHTS);
  return accountId;
}

/** Настройки актов заведения: читает сервер после проверки права в этом заведении. */
async function readSettings(venueId: string): Promise<StockActsSettings> {
  const accountId = await requireManager(venueId);

  const admin = asLooseDb(createAdminClient());
  const [stores, groups, reasons, rules] = await Promise.all([
    admin
      .from<Array<{ external_id: string; title: string }>>("stores")
      .select("external_id,title")
      .eq("account_id", accountId)
      .eq("local_venue_id", venueId)
      .is("archived_at", null)
      .order("title"),
    fetchAllRows(() =>
      admin
        .from<Array<{ id: string; name: string; parent_group_id: string | null }>>("ingredient_groups")
        .select("id,name,parent_group_id")
        .eq("account_id", accountId),
    ),
    admin
      .from<Array<{ external_id: number | string; title: string; hidden: boolean; photo_required: boolean }>>(
        "stock_discard_reasons",
      )
      .select("external_id,title,hidden,photo_required")
      .eq("account_id", accountId)
      .eq("venue_id", venueId)
      .eq("withdraw", true)
      .eq("deleted", false)
      .order("title"),
    admin
      .from<{ default_store_external_id: number | string | null; category_rules: unknown } | null>("stock_store_rules")
      .select("default_store_external_id,category_rules")
      .eq("account_id", accountId)
      .eq("venue_id", venueId)
      .maybeSingle(),
  ]);
  if (stores.error || reasons.error || rules.error) throw new Error("Не удалось загрузить настройки актов");

  const rawRules = Array.isArray(rules.data?.category_rules) ? (rules.data.category_rules as unknown[]) : [];
  const storeList = (stores.data ?? [])
    .map((s) => ({ externalId: Number(s.external_id), title: s.title }))
    .filter((s) => Number.isFinite(s.externalId));
  const storeIds = new Set(storeList.map((s) => s.externalId));
  const groupIds = new Set(groups.map((g) => g.id));
  const savedDefault =
    rules.data?.default_store_external_id == null ? null : Number(rules.data.default_store_external_id);
  return {
    stores: storeList,
    groups: groups.map((g) => ({ id: g.id, name: g.name, parentId: g.parent_group_id })),
    reasons: (reasons.data ?? []).map((r) => ({
      externalId: Number(r.external_id),
      title: r.title,
      hidden: r.hidden,
      photoRequired: r.photo_required,
    })),
    // Склад по умолчанию, ушедший в архив, показываем как «не выбран»: иначе сохранение упрётся в проверку.
    defaultStore: savedDefault != null && storeIds.has(savedDefault) ? savedDefault : null,
    categoryRules: rawRules.flatMap((e) => {
      const r = e as { groupId?: unknown; storeExternalId?: unknown };
      return typeof r.groupId === "string" && typeof r.storeExternalId === "number"
        ? [
            {
              groupId: r.groupId,
              storeExternalId: r.storeExternalId,
              invalid: !groupIds.has(r.groupId) || !storeIds.has(r.storeExternalId),
            },
          ]
        : [];
    }),
  };
}

export async function loadStockActsSettings(venueId: string): Promise<ActionResult<StockActsSettings>> {
  return actionResult(() => readSettings(venueId), "Не удалось загрузить настройки актов");
}

export async function saveStockActsSettings(
  venueId: string,
  input: {
    defaultStore: number | null;
    categoryRules: StockActsCategoryRule[];
    reasons: Array<{ externalId: number; hidden: boolean; photoRequired: boolean }>;
  },
): Promise<ActionResult<StockActsSettings>> {
  return actionResult(async () => {
    const supabase = await createClient();
    const { error } = await supabase.rpc("stock_acts_settings_save", {
      p_venue: venueId,
      p_default_store: input.defaultStore,
      p_category_rules: input.categoryRules as unknown as Json,
      p_reasons: input.reasons as unknown as Json,
    });
    if (error) throw new Error(error.message);
    revalidatePath(`/org/venues/${venueId}`);
    return readSettings(venueId);
  }, "Не удалось сохранить настройки актов");
}

async function readProcessing(venueId: string): Promise<ProcessingSettings> {
  const accountId = await requireManager(venueId);
  const admin = asLooseDb(createAdminClient());
  const [stores, products, rules] = await Promise.all([
    admin
      .from<Array<{ external_id: string; title: string }>>("stores")
      .select("external_id,title")
      .eq("account_id", accountId)
      .eq("local_venue_id", venueId)
      .is("archived_at", null)
      .order("title"),
    fetchAllRows(() =>
      admin
        .from<Array<{ id: string; name: string; measure_unit_name: string | null }>>("ingredients")
        .select("id,name,measure_unit_name")
        .eq("account_id", accountId)
        .eq("kind", "ingredient")
        .is("archived_at", null)
        .order("name")
        .order("id"),
    ),
    admin
      .from<{ processing_templates: unknown } | null>("stock_store_rules")
      .select("processing_templates")
      .eq("account_id", accountId)
      .eq("venue_id", venueId)
      .maybeSingle(),
  ]);
  if (stores.error || rules.error) throw new Error("Не удалось загрузить шаблоны переработки");
  const categories = new Map<string, number>();
  for (const p of products) {
    const name = categoryOf(p.name);
    // Категория — это начало названия до « / »: у позиции без него категории нет.
    if (name && name !== p.name.trim() && !/[[\]/]/.test(name)) categories.set(name, (categories.get(name) ?? 0) + 1);
  }
  return {
    stores: (stores.data ?? [])
      .map((s) => ({ externalId: Number(s.external_id), title: s.title }))
      .filter((s) => Number.isFinite(s.externalId)),
    products: products.map((p) => ({ id: p.id, name: p.name, unitName: p.measure_unit_name })),
    categories: [...categories].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name, "ru")),
    templates: parseProcessingTemplates(rules.data?.processing_templates),
  };
}

export async function loadProcessingSettings(venueId: string): Promise<ActionResult<ProcessingSettings>> {
  return actionResult(() => readProcessing(venueId), "Не удалось загрузить шаблоны переработки");
}

export async function saveProcessingSettings(
  venueId: string,
  templates: ProcessingTemplate[],
): Promise<ActionResult<ProcessingSettings>> {
  return actionResult(async () => {
    const supabase = asLooseDb(await createClient());
    const { error } = await supabase.rpc("stock_processing_settings_save", { p_venue: venueId, p_templates: templates });
    if (error) throw new Error(error.message);
    revalidatePath(`/org/venues/${venueId}`);
    return readProcessing(venueId);
  }, "Не удалось сохранить шаблоны переработки");
}
