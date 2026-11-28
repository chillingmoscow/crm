"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { actionResult, type ActionResult } from "@/lib/actions/result";
import { writeAuditEvent } from "@/lib/audit/write";
import { venueTableSchema, type VenueTableInput } from "@/lib/hall/schema";
import { createClient, getCachedActiveAccountId, getCachedPermissions } from "@/lib/supabase/server";

const FALLBACK = "Не удалось сохранить стол";
const idSchema = z.string().uuid("Стол не найден");

async function scope(venueId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const accountId = await getCachedActiveAccountId();
  if (!user || !accountId) throw new Error("Нет доступа к столам");
  if (!(await getCachedPermissions()).includes("org.manage_venues")) {
    throw new Error("Недостаточно прав для изменения столов");
  }
  const { data: venue } = await supabase
    .from("venues").select("id").eq("id", venueId).eq("account_id", accountId).maybeSingle();
  if (!venue) throw new Error("Заведение не найдено");
  return { supabase, user, accountId, venueId: venue.id as string };
}

function dbError(error: { code?: string; message: string }): never {
  if (error.code === "23505") throw new Error("Стол с таким номером уже есть");
  throw new Error(error.message);
}

function revalidate(venueId: string) {
  revalidatePath(`/org/venues/${venueId}`);
  revalidatePath("/crm/hall");
}

type Snapshot = { code: string; name: string };

export async function saveVenueTable(
  venueId: string,
  input: VenueTableInput,
): Promise<ActionResult<{ id: string }>> {
  return actionResult(async () => {
    const v = venueTableSchema.parse(input);
    const { supabase, user, accountId } = await scope(venueId);
    if (v.isVip && v.vipHourPrice == null) throw new Error("Укажите цену часа VIP-стола");
    const row = {
      hall_id: v.hallId, code: v.code, name: v.name, min_guests: v.minGuests, max_guests: v.maxGuests,
      console: v.console, is_vip: v.isVip, vip_hour_price: v.isVip ? v.vipHourPrice : null,
    };
    const { data: hall } = await supabase
      .from("venue_halls").select("id").eq("id", v.hallId).eq("venue_id", venueId).maybeSingle();
    if (!hall) throw new Error("Зал не найден");

    if (v.id) {
      const { data, error } = await supabase
        .from("venue_tables").update(row).eq("id", v.id).eq("venue_id", venueId).is("archived_at", null)
        .select("id");
      if (error) dbError(error);
      if (!data?.length) throw new Error("Стол не найден или в архиве");
      await writeAuditEvent({
        accountId, venueId, userId: user.id, actionCode: "crm.venue_table.updated",
        entityType: "venue_table", entityId: v.id, details: { code: v.code, name: v.name },
      });
      revalidate(venueId);
      return { id: v.id };
    }

    const { data: last } = await supabase
      .from("venue_tables").select("sort_order").eq("venue_id", venueId).eq("hall_id", v.hallId)
      .order("sort_order", { ascending: false }).limit(1);
    const sortOrder = (last?.[0]?.sort_order ?? 0) + 1;
    const { data, error } = await supabase
      .from("venue_tables")
      .insert({ ...row, account_id: accountId, venue_id: venueId, sort_order: sortOrder })
      .select("id");
    if (error) dbError(error);
    const id = data?.[0]?.id;
    if (!id) throw new Error(FALLBACK);
    await writeAuditEvent({
      accountId, venueId, userId: user.id, actionCode: "crm.venue_table.created",
      entityType: "venue_table", entityId: id, details: { code: v.code, name: v.name },
    });
    revalidate(venueId);
    return { id };
  }, FALLBACK);
}

async function setArchived(venueId: string, rawId: string, archive: boolean): Promise<void> {
  const id = idSchema.parse(rawId);
  const { supabase, user, accountId } = await scope(venueId);
  const base = supabase
    .from("venue_tables")
    .update(archive
      ? { archived_at: new Date().toISOString(), archived_by: user.id }
      : { archived_at: null, archived_by: null })
    .eq("id", id).eq("venue_id", venueId);
  const { data, error } = await (archive ? base.is("archived_at", null) : base.not("archived_at", "is", null))
    .select("id, code, name");
  if (error) dbError(error);
  // Идемпотентность: повтор по уже заархивированному/живому столу — успех без записи в журнал.
  if (!data?.length) {
    const { data: row } = await supabase
      .from("venue_tables").select("id, archived_at").eq("id", id).eq("venue_id", venueId).maybeSingle();
    if (!row) throw new Error("Стол не найден");
    return;
  }
  const t = data[0] as Snapshot;
  await writeAuditEvent({
    accountId, venueId, userId: user.id,
    actionCode: archive ? "crm.venue_table.archived" : "crm.venue_table.restored",
    entityType: "venue_table", entityId: id, details: { code: t.code, name: t.name },
  });
  revalidate(venueId);
}

export async function archiveVenueTable(venueId: string, id: string): Promise<ActionResult> {
  return actionResult(() => setArchived(venueId, id, true), FALLBACK);
}

export async function restoreVenueTable(venueId: string, id: string): Promise<ActionResult> {
  return actionResult(() => setArchived(venueId, id, false), FALLBACK);
}

export async function deleteVenueTable(venueId: string, rawId: string): Promise<ActionResult> {
  return actionResult(async () => {
    const id = idSchema.parse(rawId);
    const { supabase, user, accountId } = await scope(venueId);
    const { data, error } = await supabase
      .from("venue_tables").delete().eq("id", id).eq("venue_id", venueId).select("id, code, name");
    if (error) {
      if (error.code === "23503") throw new Error("Стол есть в бронях — отправьте его в архив");
      dbError(error);
    }
    if (!data?.length) throw new Error("Стол не найден");
    await writeAuditEvent({
      accountId, venueId, userId: user.id, actionCode: "crm.venue_table.deleted",
      entityType: "venue_table", entityId: id, details: { code: data[0].code, name: data[0].name },
    });
    revalidate(venueId);
  }, "Не удалось удалить стол");
}

/** Порядок столов внутри зала: `ids` — все столы зала в новом порядке. */
export async function reorderVenueTables(venueId: string, hallId: string, ids: string[]): Promise<ActionResult> {
  return actionResult(async () => {
    const hall = idSchema.parse(hallId);
    const order = z.array(idSchema).max(200).parse(ids);
    if (new Set(order).size !== order.length) throw new Error("Проверьте порядок столов");
    const { supabase } = await scope(venueId);
    for (const [index, id] of order.entries()) {
      const { data, error } = await supabase
        .from("venue_tables").update({ sort_order: index + 1 })
        .eq("id", id).eq("venue_id", venueId).eq("hall_id", hall).select("id");
      if (error) dbError(error);
      if (!data?.length) throw new Error("Стол не найден");
    }
    revalidate(venueId);
  }, FALLBACK);
}
