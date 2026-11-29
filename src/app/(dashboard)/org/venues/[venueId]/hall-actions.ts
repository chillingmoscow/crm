"use server";

import { errorText } from "@/lib/actions/error-text";
import { writeAuditEvent } from "@/lib/audit/write";
import { createClient, getCachedActiveAccountId } from "@/lib/supabase/server";

// ── Types ────────────────────────────────────────────────────

export type Hall = {
  id: string;
  venue_id: string;
  name: string;
  sort_order: number;
};

export type PlanObject = {
  id: string;
  kind: "table" | "partition";
  shape: "rect" | "circle";
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  name?: string;
  table_number?: string;
  capacity_comfortable?: number;
  capacity_max?: number;
  comment?: string;
};

export type HallLayout = {
  hall_id: string;
  canvas_width: number;
  canvas_height: number;
  objects: PlanObject[];
  updated_at: string;
};

// ── Helpers ──────────────────────────────────────────────────

async function getAuthDb() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return { db: supabase, user };
}

/** Зал активного аккаунта: заведение и прежнее название — для журнала. RLS отдаёт
 *  залы только участникам заведения; аккаунт сверяем, чтобы журнал не ушёл в чужой. */
async function hallScope(db: Awaited<ReturnType<typeof createClient>>, hallId: string) {
  const accountId = await getCachedActiveAccountId();
  if (!accountId) return null;
  const { data } = await db
    .from("venue_halls").select("id, venue_id, name, venues!inner(account_id)").eq("id", hallId).maybeSingle();
  const row = data as { venue_id: string; name: string; venues: { account_id: string } | { account_id: string }[] } | null;
  if (!row) return null;
  const venue = Array.isArray(row.venues) ? row.venues[0] : row.venues;
  if (venue?.account_id !== accountId) return null;
  if (!(await canManageVenue(db, row.venue_id))) return null;
  return { accountId, venueId: row.venue_id, name: row.name };
}

/** Право на заведение — в нём самом, а не в активном (как политики залов, миграция 432). */
async function canManageVenue(db: Awaited<ReturnType<typeof createClient>>, venueId: string) {
  const { data } = await db.rpc("has_venue_permission", { p_venue_id: venueId, p_permission_code: "org.manage_venues" });
  return data === true;
}

/** Заведение активного аккаунта — до записи, как `scope()` в table-actions: не нашлось —
 *  отказ, а не запись без строки журнала. */
async function venueScope(db: Awaited<ReturnType<typeof createClient>>, venueId: string) {
  const accountId = await getCachedActiveAccountId();
  if (!accountId) return null;
  const { data } = await db.from("venues").select("id").eq("id", venueId).eq("account_id", accountId).maybeSingle();
  if (!data || !(await canManageVenue(db, venueId))) return null;
  return { accountId, venueId: data.id as string };
}

// ── Hall CRUD ────────────────────────────────────────────────

export async function getVenueHalls(venueId: string): Promise<Hall[]> {
  const { db, user } = await getAuthDb();
  if (!user) return [];

  const { data } = await db
    .from("venue_halls")
    .select("id, venue_id, name, sort_order")
    .eq("venue_id", venueId)
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true });

  return (data ?? []) as Hall[];
}

export async function createVenueHall(
  venueId: string,
  name: string
): Promise<{ hall: Hall | null; error: string | null }> {
  const trimmed = name.trim();
  if (!trimmed) return { hall: null, error: "Введите название зала" };

  const { db, user } = await getAuthDb();
  if (!user) return { hall: null, error: "Не авторизован" };
  const scope = await venueScope(db, venueId);
  if (!scope) return { hall: null, error: "Заведение не найдено или нет права менять его залы" };

  // Compute next sort_order
  const { data: existing } = await db
    .from("venue_halls")
    .select("sort_order")
    .eq("venue_id", venueId)
    .order("sort_order", { ascending: false })
    .limit(1);

  const nextSort =
    ((existing?.[0] as { sort_order: number } | undefined)?.sort_order ?? -1) + 1;

  const { data, error } = await db
    .from("venue_halls")
    .insert({ venue_id: venueId, name: trimmed, sort_order: nextSort })
    .select("id, venue_id, name, sort_order")
    .single();

  if (error) return { hall: null, error: errorText(error, "Не удалось создать зал") };
  const hall = data as Hall;
  await writeAuditEvent({
    accountId: scope.accountId, venueId: scope.venueId, userId: user.id, actionCode: "crm.venue_hall.created",
    entityType: "venue_hall", entityId: hall.id, details: { name: hall.name },
  });
  return { hall, error: null };
}

export async function renameVenueHall(
  hallId: string,
  name: string
): Promise<{ error: string | null }> {
  const trimmed = name.trim();
  if (!trimmed) return { error: "Введите название зала" };

  const { db, user } = await getAuthDb();
  if (!user) return { error: "Не авторизован" };

  const scope = await hallScope(db, hallId);
  if (!scope) return { error: "Зал не найден или нет права менять залы" };
  // RLS без права на правку молча обновит 0 строк: без .select("id") журнал записал бы
  // переименование, которого не было.
  const { data, error } = await db
    .from("venue_halls")
    .update({ name: trimmed, updated_at: new Date().toISOString() })
    .eq("id", hallId)
    .select("id");
  if (error) return { error: errorText(error, "Не удалось переименовать зал") };
  if (!data?.length) return { error: "Не удалось переименовать зал: нет прав или зал удалён" };
  if (scope.name !== trimmed) {
    await writeAuditEvent({
      accountId: scope.accountId, venueId: scope.venueId, userId: user.id, actionCode: "crm.venue_hall.renamed",
      entityType: "venue_hall", entityId: hallId, details: { from: scope.name, name: trimmed },
    });
  }
  return { error: null };
}

export async function deleteVenueHall(
  hallId: string
): Promise<{ error: string | null }> {
  const { db, user } = await getAuthDb();
  if (!user) return { error: "Не авторизован" };

  const scope = await hallScope(db, hallId);
  if (!scope) return { error: "Зал не найден или нет права менять залы" };
  const { data, error } = await db.from("venue_halls").delete().eq("id", hallId).select("id");
  if (error?.code === "23503") {
    const { count } = await db
      .from("venue_tables").select("id", { count: "exact", head: true }).eq("hall_id", hallId).is("archived_at", null);
    return {
      error: count
        ? "В зале есть столы — сначала перенесите их в другой зал или отправьте в архив"
        : "В зале остались архивные столы — сначала удалите их навсегда",
    };
  }
  if (error) return { error: errorText(error, "Не удалось удалить зал") };
  if (!data?.length) return { error: "Не удалось удалить зал: нет прав или зал уже удалён" };
  await writeAuditEvent({
    accountId: scope.accountId, venueId: scope.venueId, userId: user.id, actionCode: "crm.venue_hall.deleted",
    entityType: "venue_hall", entityId: hallId, details: { name: scope.name },
  });
  return { error: null };
}

// ── Layout CRUD ──────────────────────────────────────────────

export async function getHallLayout(hallId: string): Promise<HallLayout | null> {
  const { db, user } = await getAuthDb();
  if (!user) return null;

  const { data } = await db
    .from("hall_layouts")
    .select("hall_id, canvas_width, canvas_height, objects, updated_at")
    .eq("hall_id", hallId)
    .maybeSingle();

  if (!data) return null;

  return {
    hall_id: data.hall_id,
    canvas_width: data.canvas_width,
    canvas_height: data.canvas_height,
    objects: Array.isArray(data.objects) ? (data.objects as PlanObject[]) : [],
    updated_at: data.updated_at,
  };
}

export async function saveHallLayout(
  hallId: string,
  payload: {
    canvas_width: number;
    canvas_height: number;
    objects: PlanObject[];
  }
): Promise<{ updated_at: string | null; error: string | null }> {
  const { db, user } = await getAuthDb();
  if (!user) return { updated_at: null, error: "Не авторизован" };
  const scope = await hallScope(db, hallId);
  if (!scope) return { updated_at: null, error: "Зал не найден или нет права менять залы" };

  const now = new Date().toISOString();

  const { data, error } = await db
    .from("hall_layouts")
    .upsert(
      {
        hall_id: hallId,
        canvas_width: payload.canvas_width,
        canvas_height: payload.canvas_height,
        objects: payload.objects,
        updated_at: now,
      },
      { onConflict: "hall_id" }
    )
    .select("updated_at")
    .single();

  if (error) return { updated_at: null, error: errorText(error, "Не удалось сохранить схему зала") };
  await writeAuditEvent({
    accountId: scope.accountId, venueId: scope.venueId, userId: user.id, actionCode: "crm.venue_hall.layout_updated",
    entityType: "venue_hall", entityId: hallId, details: { name: scope.name, objects: payload.objects.length },
  });
  return { updated_at: data.updated_at as string, error: null };
}
