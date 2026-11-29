"use server";

import { z } from "zod";
import { actionResult, type ActionResult } from "@/lib/actions/result";
import { writeAuditEvent } from "@/lib/audit/write";
import { mapGuestHit, mapHallDay, type GuestHit, type HallDay } from "@/lib/hall/map";
import {
  reservationInputSchema, type ReservationAction, type ReservationCommandInput,
} from "@/lib/hall/schema";
import { createClient, getCachedActiveAccountId, getCachedPermissions, getCachedUser } from "@/lib/supabase/server";
import type { Json } from "@/types/database";

async function activeVenue() {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_active_venue_id");
  if (error || typeof data !== "string") throw new Error("Выберите заведение");
  return { supabase, venueId: data };
}

export async function loadHallDay(date: string): Promise<ActionResult<HallDay>> {
  return actionResult(async () => {
    const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Проверьте дату").parse(date);
    const { supabase, venueId } = await activeVenue();
    const { data, error } = await supabase.rpc("crm_hall_day", { p_venue: venueId, p_date: day });
    if (error) throw new Error(error.message);
    return mapHallDay(data);
  }, "Не удалось загрузить зал");
}

/** Сколько броней в каждый день месяца (`month` — любой день месяца) — точки в календаре новой брони. */
export async function loadHallMonth(month: string): Promise<ActionResult<{ date: string; count: number }[]>> {
  return actionResult(async () => {
    const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Проверьте месяц").parse(month);
    const { supabase, venueId } = await activeVenue();
    const { data, error } = await supabase.rpc("crm_hall_month_load", { p_venue: venueId, p_month: day });
    if (error) throw new Error(error.message);
    return z.array(z.object({ date: z.string(), count: z.number() })).parse(data ?? []);
  }, "Не удалось загрузить календарь резервов");
}

export async function searchGuests(query: string): Promise<ActionResult<GuestHit[]>> {
  return actionResult(async () => {
    const q = z.string().max(100, "Запрос слишком длинный").parse(query).trim();
    if (q.length < 2) return [];
    const { supabase, venueId } = await activeVenue();
    const { data, error } = await supabase.rpc("crm_guest_search", { p_venue: venueId, p_query: q });
    if (error) throw new Error(error.message);
    const details = (await getCachedPermissions()).includes("crm.view_guest_details");
    return (Array.isArray(data) ? data : [])
      .map((row) => mapGuestHit(row, details))
      .filter((hit): hit is GuestHit => hit !== null);
  }, "Не удалось найти гостей");
}

/**
 * «Не используется сегодня»: стол закрыт на текущую рабочую дату заведения (или снова
 * открыт). Право — «менять брони»; сидящих гостей и брони на сегодня проверяет база.
 */
export async function setTableClosedToday(tableId: string, closed: boolean, reason = ""): Promise<ActionResult> {
  return actionResult(async () => {
    const id = z.string().uuid("Стол не найден").parse(tableId);
    const { supabase, venueId } = await activeVenue();
    const why = z.string().trim().max(200, "Причина — не длиннее 200 символов").parse(reason);
    if (closed && !why) throw new Error("Укажите причину, почему стол не используется");
    const { data, error } = await supabase.rpc("crm_table_set_closed_today", {
      p_venue: venueId, p_table: id, p_closed: closed, p_reason: closed ? why : "",
    });
    if (error) throw new Error(error.message);
    const { changed, ...out } = z.object({
      code: z.string(), name: z.string(), closedOn: z.string().nullable(), reason: z.string().nullable(), changed: z.boolean(),
    }).parse(data);
    // Ничего не поменялось (повторное нажатие) — в журнал не пишем.
    if (!changed) return;
    const [user, accountId] = await Promise.all([getCachedUser(), getCachedActiveAccountId()]);
    if (user && accountId) {
      await writeAuditEvent({
        accountId, venueId, userId: user.id, actionCode: "crm.venue_table.updated",
        entityType: "venue_table", entityId: id, details: out,
      });
    }
  }, closed ? "Не удалось закрыть стол на сегодня" : "Не удалось вернуть стол");
}

const commandSchema = z.object({
  id: z.string().uuid().optional(),
  revision: z.number().int().min(1).optional(),
  request: z.string().uuid("Повторите действие"),
  input: z.unknown(),
});

/** `request` задаёт клиент: повтор с тем же значением не создаёт вторую бронь. */
export async function reservationCommand(
  action: ReservationAction,
  command: ReservationCommandInput,
): Promise<ActionResult<{ id: string; revision: number; carsDropped?: number; carsCapped?: boolean; lateMin?: number }>> {
  return actionResult(async () => {
    if (!Object.hasOwn(reservationInputSchema, action)) throw new Error("Неизвестное действие");
    const schema = reservationInputSchema[action];
    const cmd = commandSchema.parse(command);
    const input = schema.parse(cmd.input ?? {});
    const { supabase, venueId } = await activeVenue();
    const { data, error } = await supabase.rpc("crm_reservation_command", {
      p_venue: venueId,
      p_action: action,
      p_id: (cmd.id ?? null) as string, // null, не undefined: PostgREST ищет функцию по всем аргументам
      p_revision: (cmd.revision ?? null) as number,
      p_request: cmd.request,
      p_input: input as Json,
    });
    if (error) throw new Error(error.message);
    const out = z.object({
      id: z.string(), revision: z.number(), carsDropped: z.number().int().optional(), carsCapped: z.boolean().optional(),
      lateMin: z.number().int().optional(),
    }).parse(data);
    // carsDropped — сколько новых номеров машин не вошло в карточку гостя (там до 20;
    // число — только с правом на подробности, без него — carsCapped);
    // lateMin — опоздание, записанное при посадке.
    return {
      id: out.id, revision: out.revision,
      ...(out.carsDropped ? { carsDropped: out.carsDropped } : {}),
      ...(out.carsCapped ? { carsCapped: true } : {}),
      ...(out.lateMin !== undefined ? { lateMin: out.lateMin } : {}),
    };
  }, "Не удалось сохранить резерв");
}

/**
 * «Пропуск заказан» у резерва с машинами (отметку можно снять). Ревизию резерва не
 * меняет; повтор того же состояния база не записывает. Журнал пишет база.
 */
export async function reservationPass(id: string, ordered: boolean): Promise<ActionResult<{ id: string; ordered: boolean }>> {
  return actionResult(async () => {
    const rid = z.string().uuid("Резерв недоступен. Обновите экран").parse(id);
    const on = z.boolean().parse(ordered);
    const { supabase, venueId } = await activeVenue();
    const { data, error } = await supabase.rpc("crm_reservation_pass", { p_venue: venueId, p_id: rid, p_ordered: on });
    if (error) throw new Error(error.message);
    return z.object({ id: z.string(), ordered: z.boolean() }).parse(data);
  }, "Не удалось сохранить отметку пропуска");
}
