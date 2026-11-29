"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { actionResult, type ActionResult } from "@/lib/actions/result";
import { writeAuditEvent } from "@/lib/audit/write";
import {
  DUPLICATE_QUICKRESTO_TABLE_MESSAGE, DUPLICATE_TABLE_CODE_MESSAGE, venueTableSchema, type VenueTableInput,
} from "@/lib/hall/schema";
import { readVenueQuickRestoTables, type QuickRestoTablesResult } from "@/lib/hall/quickresto-tables";
import { venueBusinessDateNow } from "@/lib/hall/venue-clock";
import { createClient, getCachedActiveAccountId } from "@/lib/supabase/server";

const FALLBACK = "Не удалось сохранить стол";
const idSchema = z.string().uuid("Стол не найден");

async function scope(venueId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const accountId = await getCachedActiveAccountId();
  if (!user || !accountId) throw new Error("Нет доступа к столам");
  const { data: venue } = await supabase
    .from("venues").select("id").eq("id", venueId).eq("account_id", accountId).maybeSingle();
  if (!venue) throw new Error("Заведение не найдено");
  // Право — в этом заведении, а не в активном: карточку правят из списка заведений.
  // Тот же помощник стоит в политиках столов и залов (миграция 432).
  const { data: allowed } = await supabase.rpc("has_venue_permission", {
    p_venue_id: venueId, p_permission_code: "org.manage_venues",
  });
  if (!allowed) throw new Error("Недостаточно прав для изменения столов");
  return { supabase, user, accountId, venueId: venue.id as string };
}

function dbError(error: { code?: string; message: string }): never {
  if (error.code === "23505") {
    throw new Error(error.message.includes("venue_tables_quickresto") ? DUPLICATE_QUICKRESTO_TABLE_MESSAGE : DUPLICATE_TABLE_CODE_MESSAGE);
  }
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
      hall_id: v.hallId, code: v.code, name: v.name,
      comfort_guests: v.comfortGuests, max_guests: v.maxGuests,
      seating_note: v.seatingNote, description: v.description, quickresto_table_id: v.quickrestoTableId,
      console: v.console, is_vip: v.isVip, vip_hour_price: v.isVip ? v.vipHourPrice : null,
    };
    const { data: hall } = await supabase
      .from("venue_halls").select("id").eq("id", v.hallId).eq("venue_id", venueId).maybeSingle();
    if (!hall) throw new Error("Зал не найден");

    const nextSortOrder = async () => {
      const { data: last } = await supabase
        .from("venue_tables").select("sort_order").eq("venue_id", venueId).eq("hall_id", v.hallId)
        .order("sort_order", { ascending: false }).limit(1);
      return (last?.[0]?.sort_order ?? 0) + 1;
    };

    if (v.id) {
      const { data: current } = await supabase
        .from("venue_tables").select("hall_id, code, name, comfort_guests, max_guests, seating_note, description, quickresto_table_id, console, is_vip, vip_hour_price")
        .eq("id", v.id).eq("venue_id", venueId).maybeSingle();
      const moved = !!current && current.hall_id !== v.hallId;
      // Что поменялось — для строки журнала «Изменено: номер, вместимость».
      const before = (current ?? {}) as Record<string, unknown>;
      const fields = current
        ? (Object.keys(row) as (keyof typeof row)[]).filter((k) => String(before[k] ?? "") !== String(row[k] ?? ""))
        : [];
      const { data, error } = await supabase
        .from("venue_tables").update(moved ? { ...row, sort_order: await nextSortOrder() } : row).eq("id", v.id).eq("venue_id", venueId).is("archived_at", null)
        .select("id");
      if (error) dbError(error);
      if (!data?.length) throw new Error("Стол не найден или в архиве");
      await writeAuditEvent({
        accountId, venueId, userId: user.id, actionCode: "crm.venue_table.updated",
        entityType: "venue_table", entityId: v.id,
        details: { code: v.code, name: v.name, fields, ...(fields.includes("code") ? { codeBefore: before.code } : {}) },
      });
      revalidate(venueId);
      return { id: v.id };
    }

    const sortOrder = await nextSortOrder();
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

/** Столы схемы Quick Resto этого заведения — для выбора «Стол в Quick Resto» в форме стола. */
export async function listQuickRestoTables(venueId: string): Promise<ActionResult<QuickRestoTablesResult>> {
  return actionResult(async () => {
    const { accountId } = await scope(venueId);
    return readVenueQuickRestoTables(accountId, venueId);
  }, "Не удалось получить столы из Quick Resto");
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
      .from("venue_tables").delete().eq("id", id).eq("venue_id", venueId).not("archived_at", "is", null).select("id, code, name");
    if (error) {
      if (error.code === "23503") throw new Error("Стол есть в бронях — удалить нельзя, он останется в архиве");
      dbError(error);
    }
    if (!data?.length) {
      const { data: row } = await supabase.from("venue_tables").select("id").eq("id", id).eq("venue_id", venueId).maybeSingle();
      throw new Error(row ? "Сначала отправьте стол в архив" : "Стол не найден");
    }
    await writeAuditEvent({
      accountId, venueId, userId: user.id, actionCode: "crm.venue_table.deleted",
      entityType: "venue_table", entityId: id, details: { code: data[0].code, name: data[0].name },
    });
    revalidate(venueId);
  }, "Не удалось удалить стол");
}

/** Порядок столов внутри зала: `ids` — все живые столы зала в новом порядке (одна атомарная команда). */
export async function reorderVenueTables(venueId: string, hallId: string, ids: string[]): Promise<ActionResult> {
  return actionResult(async () => {
    idSchema.parse(hallId);
    const order = z.array(idSchema).min(1).max(200).parse(ids);
    const { supabase, user, accountId } = await scope(venueId);
    const { error } = await supabase.rpc("venue_tables_reorder", { p_venue: venueId, p_ids: order });
    if (error) throw new Error(error.message);
    // Зал берём из переставленных столов: так в журнал попадёт то, что сделала база.
    const { data: reordered } = await supabase.from("venue_tables").select("hall_id").in("id", order);
    const halls = [...new Set((reordered ?? []).map((r) => r.hall_id as string))];
    await writeAuditEvent({
      accountId, venueId, userId: user.id, actionCode: "crm.venue_table.reordered",
      entityType: "venue_table", entityId: null, details: { hallId: halls.length === 1 ? halls[0] : null, count: order.length },
    });
    revalidate(venueId);
  }, FALLBACK);
}

/** «Не используется сегодня»: стол закрыт на текущую рабочую дату заведения (или снова открыт). */
export async function setVenueTableClosedToday(venueId: string, rawId: string, closed: boolean): Promise<ActionResult> {
  return actionResult(async () => {
    const id = idSchema.parse(rawId);
    const { supabase, user, accountId } = await scope(venueId);
    const closedOn = closed ? await venueBusinessDateNow(venueId) : null;
    const { data, error } = await supabase
      .from("venue_tables").update({ closed_on: closedOn }).eq("id", id).eq("venue_id", venueId).is("archived_at", null)
      .select("id, code, name");
    if (error) dbError(error);
    if (!data?.length) throw new Error("Стол не найден или в архиве");
    await writeAuditEvent({
      accountId, venueId, userId: user.id, actionCode: "crm.venue_table.updated",
      entityType: "venue_table", entityId: id, details: { code: data[0].code, name: data[0].name, closedOn },
    });
    revalidate(venueId);
  }, FALLBACK);
}
