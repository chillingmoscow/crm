"use server";

import { revalidatePath } from "next/cache";
import { cache } from "react";

import { writeAuditEvent } from "@/lib/audit/write";
import type { PostedToday } from "@/lib/finance/posted-today";
import { calendarDateInZone, dayStartInZone } from "@/lib/format/zoned-day";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import { createClient, getCachedPermissionChecker } from "@/lib/supabase/server";
import { LAST_DAY_OF_MONTH, WEEKDAY_LABELS } from "@/lib/finance/recurring-schedule";
import {
  countOfficialReview,
  loadOfficialReview,
  type OfficialInbox,
} from "@/lib/finance/official-inbox-data";
import { countPayoutAlerts, loadPayoutAlerts, type PayoutAlertItem } from "@/lib/finance/payout-inbox-data";
import type {
  InboxParts,
  RecurringOccurrenceRow,
  RecurringSchedule,
  RecurringTemplateInput,
  RecurringTemplateListItem,
  RecurringTemplateRow,
} from "@/types/finance";

// Повторяющиеся платежи: шаблоны с расписанием и очередь ожидаемых платежей
// (миграция 378). Права и видимость принуждает RLS; здесь — человеческие
// сообщения, точка отсчёта порождения и журнал событий.

type Supabase = Awaited<ReturnType<typeof createClient>>;

const NO_PERMISSION = "Нет прав на повторяющиеся платежи";
const ALREADY_RESOLVED = "Платёж уже разобран";

/**
 * Итог действия с ожидаемым платежом. `gone` — платёж уже разобрал кто-то
 * другой (или он больше не виден): очередь убирает карточку, а не держит её
 * с ошибкой. Константу из "use server"-файла экспортировать нельзя, поэтому
 * признак — отдельным полем.
 */
type OccurrenceActionResult = { error: string | null; gone?: boolean };
const TEMPLATE_GONE = "Не удалось сохранить: нет прав или шаблон уже удалён. Обновите страницу";

type Ctx = {
  supabase: Supabase;
  userId: string;
  accountId: string;
  timeZone: string;
  today: string;
  tomorrow: string;
};

function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Пользователь, активный аккаунт и «сегодня/завтра» в поясе аккаунта. */
async function getCtx(): Promise<Ctx | { error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Не авторизован" };
  const { data: accountId, error: accountErr } = await supabase.rpc("get_active_account_id");
  if (accountErr || !accountId) return { error: "Не удалось определить активный аккаунт" };
  const { data: tz } = await supabase.rpc("get_active_account_timezone");
  const timeZone = typeof tz === "string" && tz ? tz : "Europe/Moscow";
  const today = calendarDateInZone(new Date().toISOString(), timeZone);
  return {
    supabase,
    userId: user.id,
    accountId: accountId as unknown as string,
    timeZone,
    today,
    tomorrow: addDays(today, 1),
  };
}

async function requireManage(): Promise<string | null> {
  const can = await getCachedPermissionChecker();
  return can("finance.create_transaction") ? null : NO_PERMISSION;
}

function revalidateRecurring() {
  revalidatePath("/finance/recurring");
  revalidatePath("/finance/transactions");
  revalidatePath("/finance");
}

function scheduleColumns(s: RecurringSchedule) {
  return {
    frequency: s.frequency,
    day_of_month: s.frequency === "weekly" ? null : s.dayOfMonth,
    quarter_month: s.frequency === "quarterly" ? s.quarterMonth : null,
    weekday: s.frequency === "weekly" ? s.weekday : null,
  };
}

function validateInput(input: RecurringTemplateInput): string | null {
  if (!input.name.trim()) return "Укажите название";
  if (!Number.isFinite(input.amount) || input.amount <= 0) return "Сумма должна быть больше нуля";
  if (!input.legal_entity_id || !input.bank_account_id) return "Выберите юрлицо и счёт";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.starts_on)) return "Укажите дату начала";
  if (input.ends_on && input.ends_on < input.starts_on) return "Дата окончания раньше даты начала";
  const s = input.schedule;
  if (s.frequency === "weekly") {
    if (!Number.isInteger(s.weekday) || s.weekday < 1 || s.weekday > 7) return "Неверный день недели";
  } else {
    if (!Number.isInteger(s.dayOfMonth) || s.dayOfMonth < 1 || s.dayOfMonth > 31) return "Неверный день месяца";
    if (s.frequency === "quarterly" && ![1, 2, 3].includes(s.quarterMonth)) return "Неверный месяц квартала";
  }
  return null;
}

/**
 * Валюта шаблона — валюта выбранного счёта, прочитанная на сервере (клиенту не
 * доверяем). Счёт читаем service-role клиентом в пределах аккаунта: у
 * создающего может не быть finance.view_bank_accounts.
 */
async function bankAccountCurrency(
  ctx: Ctx,
  input: RecurringTemplateInput,
): Promise<{ currency: string } | { error: string }> {
  const { data, error } = await createAdminClient()
    .from("bank_accounts")
    .select("currency")
    .eq("id", input.bank_account_id)
    .eq("account_id", ctx.accountId)
    .eq("legal_entity_id", input.legal_entity_id)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) console.error(`[recurring] bankAccountCurrency: ${error.message}`);
  // Не найден, чужое юрлицо, архив и ошибка запроса — для пользователя одно
  // сообщение: настоящую причину не раскрываем, она в серверном логе.
  if (error || !data) return { error: "Счёт не найден. Обновите страницу" };
  return { currency: data.currency };
}

/** Валюта счёта для журнала (service-role, в пределах аккаунта); при сбое — null. */
async function accountCurrencyForAudit(ctx: Ctx, bankAccountId: string): Promise<string | null> {
  const { data } = await createAdminClient()
    .from("bank_accounts")
    .select("currency")
    .eq("id", bankAccountId)
    .eq("account_id", ctx.accountId)
    .maybeSingle();
  return data?.currency ?? null;
}

const REF_TABLES = {
  bank_account_id: "bank_accounts",
  category_id: "finance_categories",
  counterparty_id: "counterparties",
  venue_id: "venues",
} as const;

/** Названия по id для журнала правки (service-role, в пределах аккаунта). */
async function refNames(ctx: Ctx, ids: Record<keyof typeof REF_TABLES, string[]>) {
  const names = new Map<string, string>();
  const admin = createAdminClient();
  await Promise.all(
    (Object.keys(REF_TABLES) as (keyof typeof REF_TABLES)[]).map(async (field) => {
      if (ids[field].length === 0) return;
      const { data } = await admin
        .from(REF_TABLES[field])
        .select("id, name")
        .eq("account_id", ctx.accountId)
        .in("id", ids[field]);
      for (const row of data ?? []) names.set(row.id, row.name);
    }),
  );
  return names;
}

const QUARTER_MONTH_LABELS = ["1-й месяц квартала", "2-й месяц квартала", "3-й месяц квартала"];

/** Значение поля шаблона в виде, читаемом в ленте журнала. */
function humanValue(field: string, value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (field === "weekday") return WEEKDAY_LABELS[Number(value) - 1] ?? String(value);
  if (field === "day_of_month") {
    return Number(value) >= LAST_DAY_OF_MONTH ? "последний день" : `${value}-е число`;
  }
  if (field === "quarter_month") return QUARTER_MONTH_LABELS[Number(value) - 1] ?? String(value);
  return value;
}

function templateFields(input: RecurringTemplateInput, currency: string) {
  return {
    name: input.name.trim(),
    type: input.type,
    legal_entity_id: input.legal_entity_id,
    venue_id: input.venue_id,
    bank_account_id: input.bank_account_id,
    category_id: input.category_id,
    counterparty_id: input.counterparty_id,
    amount: input.amount,
    amount_varies: input.amount_varies,
    currency,
    description: input.description?.trim() || null,
    starts_on: input.starts_on,
    ends_on: input.ends_on,
    ...scheduleColumns(input.schedule),
  };
}

// ─── Шаблоны ────────────────────────────────────────────────────────────────

export async function createRecurringTemplate(
  input: RecurringTemplateInput,
): Promise<{ id: string | null; error: string | null }> {
  const denied = await requireManage();
  if (denied) return { id: null, error: denied };
  const invalid = validateInput(input);
  if (invalid) return { id: null, error: invalid };
  const ctx = await getCtx();
  if ("error" in ctx) return { id: null, error: ctx.error };
  const account = await bankAccountCurrency(ctx, input);
  if ("error" in account) return { id: null, error: account.error };

  // Прошлое задним числом не догоняем: порождение — с завтрашнего дня, а у шаблона
  // «из операции» — после дня этой операции.
  let materializeFrom = ctx.tomorrow;
  if (input.source_transaction_id) {
    const { data: src } = await ctx.supabase
      .from("transactions")
      .select("date")
      .eq("id", input.source_transaction_id)
      .maybeSingle();
    if (!src) return { id: null, error: "Исходная операция не найдена" };
    const next = addDays(calendarDateInZone(src.date, ctx.timeZone), 1);
    if (next > materializeFrom) materializeFrom = next;
  }

  const { data, error } = await ctx.supabase
    .from("finance_recurring_templates")
    .insert({
      ...templateFields(input, account.currency),
      account_id: ctx.accountId,
      source_transaction_id: input.source_transaction_id ?? null,
      materialize_from: materializeFrom,
      created_by: ctx.userId,
    })
    .select("id")
    .single();
  if (error || !data) return { id: null, error: error?.message ?? "Не удалось создать шаблон" };

  await writeAuditEvent({
    accountId: ctx.accountId,
    venueId: input.venue_id,
    userId: ctx.userId,
    actionCode: "finance.recurring.created",
    entityType: "finance_recurring_template",
    entityId: data.id,
    details: { name: input.name.trim(), amount: input.amount, type: input.type },
  });
  revalidateRecurring();
  return { id: data.id, error: null };
}

const TRACKED_FIELDS = [
  "name",
  "amount",
  "amount_varies",
  "frequency",
  "day_of_month",
  "quarter_month",
  "weekday",
  "starts_on",
  "ends_on",
  "bank_account_id",
  "category_id",
  "counterparty_id",
  "venue_id",
  "description",
] as const;

export async function updateRecurringTemplate(
  id: string,
  input: RecurringTemplateInput,
): Promise<{ error: string | null }> {
  const denied = await requireManage();
  if (denied) return { error: denied };
  const invalid = validateInput(input);
  if (invalid) return { error: invalid };
  const ctx = await getCtx();
  if ("error" in ctx) return { error: ctx.error };

  const { data: before } = await ctx.supabase
    .from("finance_recurring_templates")
    .select("*")
    .eq("id", id)
    .is("archived_at", null)
    .maybeSingle();
  if (!before) return { error: TEMPLATE_GONE };
  const account = await bankAccountCurrency(ctx, input);
  if ("error" in account) return { error: account.error };

  const fields = templateFields(input, account.currency);
  const scheduleChanged =
    before.starts_on !== fields.starts_on ||
    before.frequency !== fields.frequency ||
    before.day_of_month !== fields.day_of_month ||
    before.quarter_month !== fields.quarter_month ||
    before.weekday !== fields.weekday;

  const { data, error } = await ctx.supabase
    .from("finance_recurring_templates")
    .update({
      ...fields,
      ...(scheduleChanged ? { materialize_from: ctx.tomorrow } : {}),
      updated_by: ctx.userId,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .is("archived_at", null)
    .select("id");
  if (error) return { error: error.message };
  if (!data || data.length === 0) return { error: TEMPLATE_GONE };

  const beforeRec = before as Record<string, unknown>;
  const afterRec = fields as Record<string, unknown>;
  const changed = TRACKED_FIELDS.filter((f) => beforeRec[f] !== afterRec[f]);
  const refIds: Record<keyof typeof REF_TABLES, string[]> = {
    bank_account_id: [],
    category_id: [],
    counterparty_id: [],
    venue_id: [],
  };
  for (const f of changed) {
    if (f in REF_TABLES) {
      for (const v of [beforeRec[f], afterRec[f]]) {
        if (typeof v === "string") refIds[f as keyof typeof REF_TABLES].push(v);
      }
    }
  }
  const names = await refNames(ctx, refIds);
  const display = (f: string, v: unknown): unknown => {
    if (f in REF_TABLES) return typeof v === "string" ? (names.get(v) ?? null) : null;
    return humanValue(f, v);
  };
  const changes = changed.map((f) => ({
    field: f,
    old: display(f, beforeRec[f]),
    new: display(f, afterRec[f]),
  }));
  await writeAuditEvent({
    accountId: ctx.accountId,
    venueId: input.venue_id,
    userId: ctx.userId,
    actionCode: "finance.recurring.updated",
    entityType: "finance_recurring_template",
    entityId: id,
    details: { name: fields.name, changes },
  });
  revalidateRecurring();
  return { error: null };
}

/** Общая часть пауза/возобновление/архив/восстановление: правка + `.select("id")` + журнал. */
async function mutateTemplate(
  id: string,
  opts: {
    patch: (ctx: Ctx) => Record<string, unknown>;
    liveOnly: boolean; // true — только живой шаблон, false — только архивный
    /** Требуемое состояние паузы: "paused" — на паузе, "active" — не на паузе. */
    pauseState?: "paused" | "active";
    emptyMessage?: string;
    actionCode: string;
  },
): Promise<{ error: string | null }> {
  const denied = await requireManage();
  if (denied) return { error: denied };
  const ctx = await getCtx();
  if ("error" in ctx) return { error: ctx.error };

  let query = ctx.supabase
    .from("finance_recurring_templates")
    .update({ ...opts.patch(ctx), updated_by: ctx.userId, updated_at: new Date().toISOString() })
    .eq("id", id);
  query = opts.liveOnly ? query.is("archived_at", null) : query.not("archived_at", "is", null);
  if (opts.pauseState === "paused") query = query.not("paused_at", "is", null);
  if (opts.pauseState === "active") query = query.is("paused_at", null);
  const { data, error } = await query.select("id, name, venue_id");
  if (error) return { error: error.message };
  if (!data || data.length === 0) return { error: opts.emptyMessage ?? TEMPLATE_GONE };

  await writeAuditEvent({
    accountId: ctx.accountId,
    venueId: data[0].venue_id,
    userId: ctx.userId,
    actionCode: opts.actionCode,
    entityType: "finance_recurring_template",
    entityId: id,
    details: { name: data[0].name },
  });
  revalidateRecurring();
  return { error: null };
}

export async function pauseRecurringTemplate(id: string) {
  return mutateTemplate(id, {
    patch: () => ({ paused_at: new Date().toISOString() }),
    liveOnly: true,
    pauseState: "active",
    emptyMessage: "Шаблон уже на паузе",
    actionCode: "finance.recurring.paused",
  });
}

export async function resumeRecurringTemplate(id: string) {
  return mutateTemplate(id, {
    patch: (ctx) => ({ paused_at: null, materialize_from: ctx.tomorrow }),
    liveOnly: true,
    pauseState: "paused",
    emptyMessage: "Шаблон уже активен",
    actionCode: "finance.recurring.resumed",
  });
}

export async function archiveRecurringTemplate(id: string) {
  return mutateTemplate(id, {
    patch: (ctx) => ({ archived_at: new Date().toISOString(), archived_by: ctx.userId }),
    liveOnly: true,
    actionCode: "finance.recurring.archived",
  });
}

export async function restoreRecurringTemplate(id: string) {
  // Дни архива не догоняем: порождение продолжается с завтрашнего дня.
  return mutateTemplate(id, {
    patch: (ctx) => ({ archived_at: null, archived_by: null, materialize_from: ctx.tomorrow }),
    liveOnly: false,
    actionCode: "finance.recurring.restored",
  });
}

export async function deleteRecurringTemplate(id: string): Promise<{ error: string | null }> {
  const can = await getCachedPermissionChecker();
  if (!can("finance.delete_transaction")) return { error: "Нет прав на удаление" };
  const ctx = await getCtx();
  if ("error" in ctx) return { error: ctx.error };

  const { data, error } = await ctx.supabase
    .from("finance_recurring_templates")
    .delete()
    .eq("id", id)
    .not("archived_at", "is", null)
    .select("id, name, venue_id");
  if (error) return { error: error.message };
  if (!data || data.length === 0) {
    return { error: "Удалить можно только архивный шаблон; возможно, он уже удалён" };
  }
  await writeAuditEvent({
    accountId: ctx.accountId,
    venueId: data[0].venue_id,
    userId: ctx.userId,
    actionCode: "finance.recurring.deleted",
    entityType: "finance_recurring_template",
    entityId: id,
    details: { name: data[0].name },
  });
  revalidateRecurring();
  return { error: null };
}

/**
 * Ожидаемые платежи шаблона: сколько ждут разбора (`pending`, удалятся вместе
 * с шаблоном и не меняются при его правке) и сколько проведено (операции
 * останутся в «Транзакциях»). Видимость — по RLS ожидаемых платежей.
 */
export async function getRecurringTemplateImpact(
  id: string,
): Promise<{ pending: number; posted: number; error: string | null }> {
  const supabase = await createClient();
  const count = (status: "pending" | "posted") =>
    supabase
      .from("finance_recurring_occurrences")
      .select("id", { count: "exact", head: true })
      .eq("template_id", id)
      .eq("status", status);
  const [pending, posted] = await Promise.all([count("pending"), count("posted")]);
  const error = pending.error?.message ?? posted.error?.message ?? null;
  return { pending: pending.count ?? 0, posted: posted.count ?? 0, error };
}

export async function listRecurringTemplates(opts: {
  archived: boolean;
}): Promise<{ items: RecurringTemplateListItem[]; error: string | null }> {
  const supabase = await createClient();
  const base = supabase.from("finance_recurring_templates").select("*");
  const { data, error } = await (opts.archived
    ? base.not("archived_at", "is", null).order("archived_at", { ascending: false })
    : base.is("archived_at", null).order("name"));
  if (error) return { items: [], error: error.message };
  const rows = (data ?? []) as RecurringTemplateRow[];
  const items = await Promise.all(
    rows.map(async (row): Promise<RecurringTemplateListItem> => {
      if (opts.archived || row.paused_at) return { ...row, next_due: null };
      const { data: next } = await supabase.rpc("finance_recurring_next_due", { p_template_id: row.id });
      return { ...row, next_due: typeof next === "string" ? next : null };
    }),
  );
  return { items, error: null };
}

// ─── Очередь ожидаемых платежей ─────────────────────────────────────────────

function inboxQuery(supabase: Supabase, today: string, head: boolean) {
  return supabase
    .from("finance_recurring_occurrences")
    .select("*", head ? { count: "exact", head: true } : undefined)
    .eq("status", "pending")
    .or(`postponed_to.is.null,postponed_to.lte.${today}`);
}

/**
 * Очередь «На разбор»: ожидаемые повторяющиеся платежи, официальная часть
 * зарплаты активного заведения, которую крон не провёл сам (`official`), и
 * карточки выплат зарплаты по плану (`payout`). Ошибка одной части не прячет
 * остальные.
 */
export async function listInbox(): Promise<{
  items: RecurringOccurrenceRow[];
  official: OfficialInbox;
  payout: PayoutAlertItem[];
  error: string | null;
}> {
  const officialPromise = loadOfficialReview();
  const payoutPromise = loadPayoutAlerts();
  const ctx = await getCtx();
  if ("error" in ctx) {
    const [official, payout] = await Promise.all([officialPromise, payoutPromise]);
    return { items: [], official: official.data, payout: payout.items, error: ctx.error };
  }
  // Порождаем недостающие сроки сейчас — cron может быть ещё не отработавшим.
  const { error: materializeError } = await ctx.supabase.rpc("finance_recurring_materialize_mine");
  if (materializeError) console.error(`[recurring] materialize_mine: ${materializeError.message}`);
  let items: RecurringOccurrenceRow[] = [];
  let error: string | null = null;
  try {
    items = await fetchAllRows<RecurringOccurrenceRow>(() =>
      asLooseDb(ctx.supabase)
        .from<RecurringOccurrenceRow[]>("finance_recurring_occurrences")
        .select("*")
        .eq("status", "pending")
        .or(`postponed_to.is.null,postponed_to.lte.${ctx.today}`)
        .order("due_date"),
    );
  } catch (e) {
    error = e instanceof Error ? e.message : "Не удалось загрузить платежи";
  }
  const [official, payout] = await Promise.all([officialPromise, payoutPromise]);
  return { items, official: official.data, payout: payout.items, error: error ?? official.error ?? payout.error };
}

/**
 * Число дел «На разбор». Меню и главная в одном рендере считают его оба —
 * внутренняя часть под `React.cache`, чтобы материализация и подсчёт шли раз
 * на запрос. Экспорт — обычная async-функция: модуль `"use server"`, и его же
 * зовёт клиент (`useInboxCount`), где кэша запроса нет и он не нужен.
 */
export async function countInbox(): Promise<number> {
  const { payments, official, payouts } = await countInboxOnce();
  return payments + official + payouts;
}

/**
 * То же число по частям и сколько из них срочных — для пункта на главной.
 * Просроченные считает тот же «сегодня» аккаунта, что и карточка платежа;
 * сбой этих двух чтений только снимает срочность, пункт остаётся.
 */
export async function countInboxParts(): Promise<InboxParts> {
  const total = await countInboxOnce();
  const [overdue, urgentPayouts] = await Promise.all([
    total.payments ? countOverdue() : 0,
    total.payouts ? countPayoutAlerts(true).catch(() => 0) : 0,
  ]);
  return { ...total, overdue, urgentPayouts };
}

/** Ожидаемые платежи, срок которых (с учётом переноса, `effectiveDueDate`) уже прошёл. */
async function countOverdue(): Promise<number> {
  const ctx = await getCtx();
  if ("error" in ctx) return 0;
  const { count, error } = await ctx.supabase
    .from("finance_recurring_occurrences")
    .select("id", { count: "exact", head: true })
    .eq("status", "pending")
    .or(`and(postponed_to.is.null,due_date.lt.${ctx.today}),postponed_to.lt.${ctx.today}`);
  if (error) console.error(`[recurring] countOverdue: ${error.message}`);
  return count ?? 0;
}

const countInboxOnce = cache(async (): Promise<Pick<InboxParts, "payments" | "official" | "payouts">> => {
  const ctx = await getCtx();
  if ("error" in ctx) return { payments: 0, official: 0, payouts: 0 };
  // Страховка от молчащего cron, как в listInbox: счётчик сам порождает
  // наступившие сроки. После первого запуска за день совпадений нет — дёшево.
  const { error: materializeError } = await ctx.supabase.rpc("finance_recurring_materialize_mine");
  if (materializeError) console.error(`[recurring] materialize_mine: ${materializeError.message}`);
  const [{ count, error }, official, payouts] = await Promise.all([
    inboxQuery(ctx.supabase, ctx.today, true),
    // Официальная часть и выплаты по плану; без таблицы (выкатка раньше миграции) — 0.
    countOfficialReview().catch(() => 0),
    countPayoutAlerts().catch(() => 0),
  ]);
  if (error) console.error(`[recurring] countInbox: ${error.message}`);
  return { payments: count ?? 0, official, payouts };
});

/**
 * Повторяющиеся платежи, проведённые сегодня (день — в поясе аккаунта), — для
 * итога дня в пустой очереди. Сумма — из самой операции: при проведении её
 * могли поправить. Операция, которую человек не видит, приходит без суммы.
 */
export async function getPostedToday(): Promise<PostedToday[]> {
  const ctx = await getCtx();
  if ("error" in ctx) return [];
  const { data, error } = await ctx.supabase
    .from("finance_recurring_occurrences")
    .select("type, transaction:transactions!finance_recurring_occurrences_transaction_fk(amount, currency)")
    .eq("status", "posted")
    .gte("resolved_at", dayStartInZone(ctx.today, ctx.timeZone));
  if (error) {
    console.error(`[recurring] getPostedToday: ${error.message}`);
    return [];
  }
  return (data ?? []).map((row) => ({
    type: row.type,
    amount: row.transaction ? Number(row.transaction.amount) : null,
    currency: row.transaction?.currency ?? null,
  }));
}

async function auditOccurrence(
  ctx: Ctx,
  row: { id: string; name: string; venue_id: string | null; due_date: string; amount: number },
  actionCode: string,
  extra: Record<string, unknown> = {},
) {
  await writeAuditEvent({
    accountId: ctx.accountId,
    venueId: row.venue_id,
    userId: ctx.userId,
    actionCode,
    entityType: "finance_recurring_occurrence",
    entityId: row.id,
    details: { name: row.name, due_date: row.due_date, amount: row.amount, ...extra },
  });
}

export async function postOccurrence(
  id: string,
  patch: {
    amount: number;
    date: string;
    bank_account_id: string;
    category_id: string | null;
    counterparty_id: string | null;
    venue_id: string | null;
    description: string | null;
  },
): Promise<OccurrenceActionResult & { transactionId: string | null }> {
  const denied = await requireManage();
  if (denied) return { transactionId: null, error: denied };
  const ctx = await getCtx();
  if ("error" in ctx) return { transactionId: null, error: ctx.error };

  const { data, error } = await ctx.supabase.rpc("finance_recurring_post", {
    p_occurrence: id,
    p_amount: patch.amount,
    p_date: patch.date,
    p_bank_account: patch.bank_account_id,
    p_category: patch.category_id,
    p_counterparty: patch.counterparty_id,
    p_venue: patch.venue_id,
    p_description: patch.description,
  });
  if (error || !data) {
    // finance_recurring_post поднимает ровно этот текст, если платёж не pending.
    if (error?.message === ALREADY_RESOLVED) {
      return { transactionId: null, error: ALREADY_RESOLVED, gone: true };
    }
    return { transactionId: null, error: error?.message ?? "Не удалось провести платёж" };
  }

  const { data: occ } = await ctx.supabase
    .from("finance_recurring_occurrences")
    .select("id, name, venue_id, due_date")
    .eq("id", id)
    .maybeSingle();
  await auditOccurrence(
    ctx,
    {
      id,
      name: occ?.name ?? "",
      venue_id: patch.venue_id ?? occ?.venue_id ?? null,
      due_date: occ?.due_date ?? "",
      amount: patch.amount,
    },
    "finance.recurring_occurrence.posted",
    {
      transaction_id: data,
      currency: await accountCurrencyForAudit(ctx, patch.bank_account_id),
    },
  );
  revalidateRecurring();
  revalidatePath("/finance/accounts");
  return { transactionId: data as string, error: null };
}

export async function skipOccurrence(id: string): Promise<OccurrenceActionResult> {
  const denied = await requireManage();
  if (denied) return { error: denied };
  const ctx = await getCtx();
  if ("error" in ctx) return { error: ctx.error };

  const { data, error } = await ctx.supabase
    .from("finance_recurring_occurrences")
    .update({ status: "skipped", resolved_by: ctx.userId, resolved_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", "pending")
    .select("id, name, venue_id, due_date, amount");
  if (error) return { error: error.message };
  if (!data || data.length === 0) return { error: ALREADY_RESOLVED, gone: true };

  await auditOccurrence(ctx, data[0], "finance.recurring_occurrence.skipped");
  revalidateRecurring();
  return { error: null };
}

export async function postponeOccurrence(id: string, to: string): Promise<OccurrenceActionResult> {
  const denied = await requireManage();
  if (denied) return { error: denied };
  const ctx = await getCtx();
  if ("error" in ctx) return { error: ctx.error };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(to) || to <= ctx.today) {
    return { error: "Перенести можно только на дату позже сегодняшней" };
  }

  const { data, error } = await ctx.supabase
    .from("finance_recurring_occurrences")
    .update({ postponed_to: to })
    .eq("id", id)
    .eq("status", "pending")
    .select("id, name, venue_id, due_date, amount");
  if (error) return { error: error.message };
  if (!data || data.length === 0) return { error: ALREADY_RESOLVED, gone: true };

  await auditOccurrence(ctx, data[0], "finance.recurring_occurrence.postponed", { postponed_to: to });
  revalidateRecurring();
  return { error: null };
}
