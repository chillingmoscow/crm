"use server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import { errorText } from "@/lib/actions/error-text";
import {
  deleteBlockerSections,
  venueDeleteRefusal,
  type DeleteBlockerSection,
} from "@/lib/org/delete-blockers";
import { revalidatePath } from "next/cache";
import type { Json, VenueType, WorkingHours } from "@/types/database";

type VenueData = {
  name: string;
  type: VenueType;
  address?: string;
  phone?: string;
  currency: string;
  timezone: string;
  workingHours: WorkingHours;
  comment?: string | null;
  defaultLegalEntityId?: string | null;
  /** Порог по сумме расхождения (₽) для авто-маркера пересчёта. */
  inventoryRecountThresholdSum?: number;
  /** Порог по проценту расхождения (%) для авто-маркера пересчёта. */
  inventoryRecountThresholdPercent?: number;
};

export async function createVenue(
  data: VenueData
): Promise<{ id: string | null; error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { id: null, error: "Не авторизован" };

  const { data: account } = await supabase
    .from("accounts")
    .select("id")
    .eq("owner_id", user.id)
    .maybeSingle();

  if (!account) return { id: null, error: "Аккаунт не найден" };

  const { data: venue, error } = await supabase
    .from("venues")
    .insert({
      account_id:    account.id,
      name:          data.name,
      type:          data.type,
      address:       data.address ?? null,
      phone:         data.phone ?? null,
      currency:      data.currency,
      timezone:      data.timezone,
      working_hours: data.workingHours as unknown as Json,
    })
    .select("id")
    .single();

  if (error) return { id: null, error: error.message };

  // Auto-add owner to user_venue_roles for the new venue.
  // После Stage D venue-scoped refactor system-role marker — venue_id IS NULL.
  const { data: ownerRole } = await supabase
    .from("roles")
    .select("id")
    .eq("code", "owner")
    .is("venue_id", null)
    .single();

  if (ownerRole) {
    await supabase.from("user_venue_roles").insert({
      user_id:  user.id,
      venue_id: venue.id,
      role_id:  ownerRole.id,
    });
  }

  // Сидим preset кастомных ролей (Управляющий/Админ/Бухгалтер/Хостес/
  // Официант) в новом venue. Если ошибка — не валим: venue + owner UVR
  // уже созданы, юзер может позже добавить роли вручную в /people/roles.
  // RPC ещё не во вшитых Database-типах (миграция 167 свежая) — cast
  // чтобы развязать pipeline до регенерации `supabase gen types`.
  const rpc = (
    supabase.rpc as unknown as (
      fn: string,
      args: Record<string, unknown>,
    ) => Promise<{ error: { message: string } | null }>
  ).bind(supabase);
  const { error: seedError } = await rpc("seed_default_venue_roles", {
    p_venue_id: venue.id,
  });
  if (seedError) {
    console.error("[createVenue] seed_default_venue_roles failed", seedError);
  }

  revalidatePath("/org/venues");
  return { id: venue.id, error: null };
}

export async function updateVenue(
  id: string,
  data: VenueData
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Не авторизован" };

  const { data: updated, error } = await supabase
    .from("venues")
    .update({
      name:                    data.name,
      type:                    data.type,
      address:                 data.address ?? null,
      phone:                   data.phone ?? null,
      currency:                data.currency,
      timezone:                data.timezone,
      working_hours:           data.workingHours as unknown as Json,
      comment:                 data.comment ?? null,
      // Composite FK from migration 036 enforces that the legal entity
      // belongs to the venue's account. Passing undefined leaves the
      // column unchanged; null clears it.
      ...(data.defaultLegalEntityId !== undefined
        ? { default_legal_entity_id: data.defaultLegalEntityId }
        : {}),
      // Inventory recount thresholds (миграция 209). Per-venue настройка
      // авто-маркера: пропускаем undefined, чтобы не затирать предыдущие
      // значения когда форма не редактировала эти поля.
      ...(data.inventoryRecountThresholdSum !== undefined
        ? { inventory_recount_threshold_sum: data.inventoryRecountThresholdSum }
        : {}),
      ...(data.inventoryRecountThresholdPercent !== undefined
        ? { inventory_recount_threshold_percent: data.inventoryRecountThresholdPercent }
        : {}),
    })
    .eq("id", id)
    .select("id");

  if (error) return { error: error.message };
  // RLS venues_update (org.manage_venues) молча пропускает строку без
  // прав: без проверки пользователь видел бы «Сохранено», а данные стояли.
  if (!updated?.length) return { error: NO_EDIT_RIGHTS };

  revalidatePath("/org/venues");
  revalidatePath(`/org/venues/${id}`);
  return { error: null };
}

const NO_EDIT_RIGHTS =
  "Нет прав менять это заведение. Их выдаёт владелец аккаунта в настройках должности";

/**
 * Пороги авто-маркера пересчёта (миграция 209) — вкладка «Инвентаризация»
 * карточки. Отдельно от `updateVenue`: секция сохраняется своей частью
 * общей полосы и не должна переписывать поля «Основного».
 */
export async function updateVenueRecountThresholds(
  id: string,
  values: { sum: number; percent: number },
): Promise<{ error: string | null }> {
  if (!Number.isFinite(values.sum) || values.sum < 0)
    return { error: "Порог по сумме не может быть меньше нуля" };
  if (!Number.isFinite(values.percent) || values.percent < 0 || values.percent > 100)
    return { error: "Порог по проценту должен быть от 0 до 100" };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Не авторизован" };

  // Колонки миграции 209 ещё не в Database-типах.
  const { data: updated, error } = await asLooseDb(supabase)
    .from<{ id: string }[]>("venues")
    .update({
      inventory_recount_threshold_sum: values.sum,
      inventory_recount_threshold_percent: values.percent,
    })
    .eq("id", id)
    .select("id");
  if (error) return { error: error.message };
  if (!updated?.length) return { error: NO_EDIT_RIGHTS };

  revalidatePath(`/org/venues/${id}`);
  return { error: null };
}

// ────────────────────────────────────────────────────────────────────────
//  Archive / Restore / Hard-delete — docs/CONVENTIONS.md §2
// ────────────────────────────────────────────────────────────────────────

export type VenueArchiveImpact = {
  documents: number;
  transactions: number;
  staff: number;
  departments: number;
  roles: number;
  invitations: number;
  halls: number;
  stores: number;
  bankAccounts: number;
  /** Столы заведения — удаляются вместе с ним. */
  tables: number;
  /** Брони заведения — удаляются вместе с ним (миграция 432). */
  reservations: number;
  /**
   * Статьи ФОТ должностей: без операций удаляются, с операциями уходят
   * в архив (миграция 434).
   */
  payrollCategories: number;
};

/**
 * Что мешает удалить заведение навсегда — RPC venue_delete_blockers
 * (миграция 434) с проверкой владельца внутри. При сбое — пусто: удаление
 * всё равно проверит база и ответит на 23503.
 */
async function loadVenueDeleteBlockers(
  supabase: Awaited<ReturnType<typeof createClient>>,
  venueId: string,
): Promise<DeleteBlockerSection[]> {
  const { data, error } = await supabase.rpc("venue_delete_blockers", { p_venue_id: venueId });
  if (error) {
    console.error("[venue_delete_blockers]", error);
    return [];
  }
  return deleteBlockerSections(data ?? []);
}

/**
 * Считает связанные сущности заведения для окон архивации и удаления.
 * Окна видит только владелец аккаунта, а RLS прячет у архивного (не
 * активного) заведения залы, приглашения, столы и брони — тогда окно
 * удаления недосчитывало бы то, что сотрётся. Поэтому после проверки
 * владельца всё считается service-role клиентом. Не владельцу и для
 * ненайденного заведения — нули.
 */
export async function getVenueArchiveImpact(
  id: string
): Promise<VenueArchiveImpact> {
  const zero: VenueArchiveImpact = {
    documents: 0, transactions: 0, staff: 0, departments: 0,
    roles: 0, invitations: 0, halls: 0, stores: 0, bankAccounts: 0,
    tables: 0, reservations: 0, payrollCategories: 0,
  };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return zero;
  const ownerCheck = await assertVenueOwner(supabase, id, user.id);
  if (!ownerCheck.ok) return zero;

  const db = asLooseDb(createAdminClient());
  // count={ count: 'exact', head: true } — не возвращает строки, только count
  const headOpts = { count: "exact" as const, head: true };

  const [
    documents, transactions, staff, departments,
    roles, invitations, halls, stores, bankAccounts,
    tables, reservations, payrollCategories,
  ] = await Promise.all([
    db.from("documents").select("id", headOpts).eq("venue_id", id),
    db.from("transactions").select("id", headOpts).eq("venue_id", id),
    db.from("user_venue_roles").select("user_id", headOpts).eq("venue_id", id),
    db.from("departments").select("id", headOpts).eq("venue_id", id),
    db.from("roles").select("id", headOpts).eq("venue_id", id),
    db.from("invitations").select("id", headOpts).eq("venue_id", id),
    db.from("venue_halls").select("id", headOpts).eq("venue_id", id),
    db.from("stores").select("id", headOpts).eq("local_venue_id", id),
    db.from("bank_accounts").select("id", headOpts).eq("venue_id", id),
    db.from("venue_tables").select("id", headOpts).eq("venue_id", id),
    db.from("reservations").select("id", headOpts).eq("venue_id", id),
    countPayrollCategories(db, id),
  ]);

  return {
    documents:    documents.count ?? zero.documents,
    transactions: transactions.count ?? zero.transactions,
    staff:        staff.count ?? zero.staff,
    departments:  departments.count ?? zero.departments,
    roles:        roles.count ?? zero.roles,
    invitations:  invitations.count ?? zero.invitations,
    halls:        halls.count ?? zero.halls,
    stores:       stores.count ?? zero.stores,
    bankAccounts: bankAccounts.count ?? zero.bankAccounts,
    tables:       tables.count ?? zero.tables,
    reservations: reservations.count ?? zero.reservations,
    payrollCategories,
  };
}

/** Статьи ФОТ должностей заведения (у каждой должности — своя). */
async function countPayrollCategories(
  db: ReturnType<typeof asLooseDb>,
  venueId: string,
): Promise<number> {
  const { data: roles } = await db.from("roles").select("id").eq("venue_id", venueId);
  const ids = ((roles ?? []) as Array<{ id: string }>).map((r) => r.id);
  if (ids.length === 0) return 0;
  const { count } = await db
    .from("finance_categories")
    .select("id", { count: "exact", head: true })
    .in("payroll_role_id", ids);
  return count ?? 0;
}

/**
 * История, из-за которой заведение нельзя удалить навсегда (зарплата,
 * продажи, задачи графика…), по разделам — для окна удаления в архиве.
 * Пусто — удалить можно. Не владельцу — пусто (RPC откажет).
 */
export async function getVenueDeleteBlockers(id: string): Promise<DeleteBlockerSection[]> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return [];
  return loadVenueDeleteBlockers(supabase, id);
}

/**
 * Owner-check через venue.account_id → accounts.owner_id. Read-only.
 * Используем вместо has_permission в archive/restore/delete, потому что
 * has_permission резолвится через get_active_venue_id() — а после
 * архивации текущего venue active context сбрасывается (см. archiveVenue),
 * и has_permission вернёт false. Owner-check не зависит от active_venue.
 * archive/restore/delete по дизайну owner-only — это контрактное решение
 * (org.delete_venue уже owner-only в seed; org.manage_venues тоже).
 */
async function assertVenueOwner(
  supabase: Awaited<ReturnType<typeof createClient>>,
  venueId: string,
  userId: string,
): Promise<
  | { ok: true; account_id: string; name: string; archived: boolean }
  | { ok: false; error: string }
> {
  const db = asLooseDb(supabase);
  const { data: venue } = await db
    .from<{ id: string; name: string; account_id: string; archived_at: string | null }>(
      "venues",
    )
    .select("id, name, account_id, archived_at")
    .eq("id", venueId)
    .maybeSingle();
  if (!venue) return { ok: false, error: "Заведение не найдено" };

  const { data: account } = await db
    .from<{ owner_id: string }>("accounts")
    .select("owner_id")
    .eq("id", venue.account_id)
    .maybeSingle();
  if (!account || account.owner_id !== userId) {
    return { ok: false, error: "Действие доступно только владельцу аккаунта" };
  }
  return {
    ok: true,
    account_id: venue.account_id,
    name: venue.name,
    archived: venue.archived_at !== null,
  };
}

/**
 * Архивирует заведение (soft-delete). Скрывает из всех живых списков,
 * связанные данные не трогаются. Идемпотентно: повторный вызов на
 * уже архивном venue → success без изменений. confirmName проверяется
 * на сервере; клиент использует это для UX.
 */
export async function archiveVenue(
  id: string,
  opts: { confirmName: string }
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Не авторизован" };

  const ownerCheck = await assertVenueOwner(supabase, id, user.id);
  if (!ownerCheck.ok) return { error: ownerCheck.error };

  // archived_at/archived_by — миграция 198, ещё не в Database-типах,
  // используем asLooseDb (как другие свежие миграции в проекте).
  const db = asLooseDb(supabase);
  const { data: venueRow, error: fetchErr } = await db
    .from<{ id: string; name: string; archived_at: string | null }>("venues")
    .select("id, name, archived_at")
    .eq("id", id)
    .maybeSingle();
  if (fetchErr) return { error: fetchErr.message };
  if (!venueRow) return { error: "Заведение не найдено" };

  if (venueRow.archived_at) {
    // Идемпотентно: уже в архиве — успех без действия.
    return { error: null };
  }

  if (opts.confirmName.trim() !== venueRow.name.trim()) {
    return { error: "Введите название точно как у заведения" };
  }

  const { error: updateErr } = await db
    .from("venues")
    .update({
      archived_at: new Date().toISOString(),
      archived_by: user.id,
    })
    .eq("id", id);
  if (updateErr) return { error: updateErr.message };

  // Сброс active_venue_id у всех профилей, у которых это venue активное —
  // иначе get_active_venue_id() вернёт NULL (из-за archived_at-фильтра
  // в самой функции), но в profiles останется устаревшая ссылка.
  // Делаем через admin client, чтобы охватить всех юзеров (не только
  // текущего): RLS на profiles ограничивает write своим id.
  const admin = createAdminClient();
  await asLooseDb(admin)
    .from("profiles")
    .update({ active_venue_id: null })
    .eq("active_venue_id", id);

  revalidatePath("/org/venues");
  revalidatePath("/org/venues/archive");
  revalidatePath(`/org/venues/${id}`);
  // sidebar / venue switcher отрисовывается в dashboard layout
  revalidatePath("/", "layout");
  return { error: null };
}

/**
 * Восстанавливает заведение из архива. Снимает флаг archived_at —
 * venue снова доступно во всех списках. profiles.active_venue_id
 * НЕ восстанавливается (пользователь сам переключится на venue).
 */
export async function restoreVenue(
  id: string
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Не авторизован" };

  const ownerCheck = await assertVenueOwner(supabase, id, user.id);
  if (!ownerCheck.ok) return { error: ownerCheck.error };

  // venues_select_archived_owner пустит owner'а к archived row
  const db = asLooseDb(supabase);
  const { data: venueRow, error: fetchErr } = await db
    .from<{ id: string; archived_at: string | null }>("venues")
    .select("id, archived_at")
    .eq("id", id)
    .maybeSingle();
  if (fetchErr) return { error: fetchErr.message };
  if (!venueRow) return { error: "Заведение не найдено" };
  if (!venueRow.archived_at) return { error: null }; // уже live

  const { error: updateErr } = await db
    .from("venues")
    .update({ archived_at: null, archived_by: null })
    .eq("id", id);
  if (updateErr) return { error: updateErr.message };

  revalidatePath("/org/venues");
  revalidatePath("/org/venues/archive");
  revalidatePath(`/org/venues/${id}`);
  revalidatePath("/", "layout");
  return { error: null };
}

/**
 * Полное удаление заведения с каскадом. Только из архива: живое заведение
 * сначала архивируют (docs/CONVENTIONS.md §2); то же требует политика
 * venues_delete (миграция 433). По миграциям 197+198+432:
 *   - CASCADE: departments, invitations (с role_id CASCADE), roles
 *     (с role_permissions + UVR + invitations CASCADE), user_venue_roles,
 *     venue_halls (→ hall_layouts), venue_tables, reservations (триггер
 *     venues_purge_reservations — брони удаляются до каскада по столам).
 *   - SET NULL: audit_logs, bank_accounts.venue_id, documents.venue_id,
 *     notifications.venue_id, profiles.active_venue_id, stores.local_venue_id,
 *     transactions.venue_id.
 *   - Статьи ФОТ должностей: без операций удаляются, с операциями уходят
 *     в архив отвязанными (триггер payroll_role_category_release, 434).
 *   - Настройки заведения (зарплата, продажи, списания, задачи графика)
 *     стирает триггер venues_purge_settings (434).
 * Заведение с историей (смены, чек-листы, продажи, касса, поставки, гости,
 * брони, зарплата, списания…) удалить нельзя: держат ключи без каскада
 * и проверки истории в триггерах (432, 434). Окно удаления заранее
 * показывает это по getVenueDeleteBlockers, а действие отказывает
 * по-русски, если история появилась уже после открытия окна.
 */
export async function deleteVenue(
  id: string,
  opts: { confirmName: string }
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Не авторизован" };

  const ownerCheck = await assertVenueOwner(supabase, id, user.id);
  if (!ownerCheck.ok) return { error: ownerCheck.error };

  if (!ownerCheck.archived) {
    return {
      error: "Удалить навсегда можно только заведение из архива. Сначала отправьте его в архив",
    };
  }

  if (opts.confirmName.trim() !== ownerCheck.name.trim()) {
    return { error: "Введите название точно как у заведения" };
  }

  // audit-событие venue.deleted эмитится триггером venues_audit_trigger
  // (миграция 156+198) перед физическим DELETE. Под RLS отказ не даёт
  // ошибки, а молча удаляет 0 строк, — поэтому проверяем, что строка ушла.
  const { data: deleted, error: deleteErr } = await supabase
    .from("venues")
    .delete()
    .eq("id", id)
    .select("id");
  if (deleteErr) {
    // 23503 — ссылки без каскада (зарплата, кандидаты…); «Удалить заведение
    // навсегда нельзя…» — проверки истории в триггерах (брони, смены,
    // продажи, касса…). Заведение остаётся в архиве; что мешает — по тем же
    // разделам, что в окне.
    if (venueDeleteRefusal(deleteErr, []) !== null) {
      const sections = await loadVenueDeleteBlockers(supabase, id);
      return { error: venueDeleteRefusal(deleteErr, sections) };
    }
    return { error: errorText(deleteErr, "Не удалось удалить заведение") };
  }
  if (!deleted || deleted.length === 0) {
    return {
      error: "Заведение не удалено: удалить навсегда можно только заведение из архива",
    };
  }

  revalidatePath("/org/venues");
  revalidatePath("/org/venues/archive");
  revalidatePath("/", "layout");
  return { error: null };
}
