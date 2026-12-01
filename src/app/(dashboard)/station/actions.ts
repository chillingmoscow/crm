"use server";

import { createHash } from "node:crypto";
import { z } from "zod";

import { actionResult, type ActionResult } from "@/lib/actions/result";
import { asLooseDb } from "@/lib/supabase/loose";
import { createClient, getCachedUser } from "@/lib/supabase/server";
import { parseHallAlerts, type HallAlertKind, type HallAlerts, type OrderMatchAlert } from "@/lib/hall/alerts";
import { payoutRow, type StationPayoutRow } from "@/lib/workstation/home-payouts";
import { stationVenue } from "@/lib/workstation/station-day";
import type { ReservationsBlockData } from "@/lib/workstation/home-reservations";

import {
  loadMetricsBlock,
  loadPayoutsBlock,
  loadReservationsBlock,
  loadShiftBlock,
  loadTasksBlock,
  type MetricsBlockData,
  type PayoutsBlockData,
  type ShiftBlockData,
  type TasksBlockData,
} from "./data";

/**
 * Обновление блоков главной станции. Каждый блок перечитывает себя сам (раз в
 * минуту и после действий в нём) и кладёт ответ в своё состояние — не через
 * `revalidatePath`, поэтому обновление не теряется при записи адреса.
 */

const FALLBACK = "Не удалось обновить блок";

export async function refreshReservationsBlock(): Promise<ActionResult<ReservationsBlockData>> {
  return actionResult(loadReservationsBlock, FALLBACK);
}

export async function refreshTasksBlock(): Promise<ActionResult<TasksBlockData>> {
  return actionResult(loadTasksBlock, FALLBACK);
}

export async function refreshMetricsBlock(): Promise<ActionResult<MetricsBlockData>> {
  return actionResult(loadMetricsBlock, FALLBACK);
}

export async function refreshShiftBlock(): Promise<ActionResult<ShiftBlockData>> {
  return actionResult(loadShiftBlock, FALLBACK);
}

export async function refreshPayoutsBlock(): Promise<ActionResult<PayoutsBlockData>> {
  return actionResult(loadPayoutsBlock, FALLBACK);
}

/**
 * «Выдал(а)» (`done = true`) и снятие отметки (`false`) — только отметка
 * «отдал(а) на руки»: деньги, финансы и состояние строки плана не меняются.
 * Права, рабочий день и журнал проверяет и пишет база; ответ — обновлённая
 * строка, блок кладёт её в своё состояние.
 */
export async function markHandedOut(rowId: string, done: boolean): Promise<ActionResult<StationPayoutRow>> {
  return actionResult(async () => {
    const { data, error } = await asLooseDb(await createClient()).rpc("station_payout_hand_out", {
      p_row: rowId,
      p_done: done,
    });
    if (error) throw new Error(error.message);
    const row = payoutRow(data);
    if (!row) throw new Error("Не удалось отметить выдачу");
    return row;
  }, "Не удалось отметить выдачу");
}

/**
 * Напоминания станции из «Резервов» (кальян к приходу, 484; «это резерв?», 486): когда
 * пора, права и заведение решает база (`crm_hall_alerts`).
 */
export async function loadHallAlerts(): Promise<ActionResult<HallAlerts>> {
  return actionResult(async () => {
    const { venueId } = await stationVenue();
    const { data, error } = await asLooseDb(await createClient()).rpc("crm_hall_alerts", { p_venue: venueId });
    if (error) throw new Error(error.message);
    return parseHallAlerts(data);
  }, "Не удалось загрузить напоминания");
}

/** «Передал(а)»: напоминание уходит со всех вкладок станции (пульс раздела резервов). */
export async function ackHallAlert(reservationId: string, kind: HallAlertKind, orderId?: number): Promise<ActionResult> {
  return actionResult(async () => {
    const { venueId } = await stationVenue();
    const { error } = await asLooseDb(await createClient()).rpc("crm_hall_alert_ack", {
      p_venue: venueId,
      p_reservation: reservationId,
      p_kind: kind,
      p_order: orderId ?? null,
    });
    if (error) throw new Error(error.message);
  }, "Не удалось отметить");
}

/**
 * Ключ запроса посадки из подсказки: `seat-alert:<резерв>:<ревизия>` и тот, кто вошёл.
 * Один и тот же на повтор (обрыв сети, перезагрузка при выкатке) — база вернёт прежний
 * ответ, а не «резерв изменился»; у другого сотрудника — свой.
 */
function seatAlertRequest(reservationId: string, revision: number, userId: string): string {
  const h = createHash("sha256").update(`seat-alert:${reservationId}:${revision}:${userId}`).digest("hex");
  // Вид UUID v5 (версия и вариант), чтобы ключ проходил любые проверки формата.
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const seatAlertSchema = z.object({ reservationId: z.string().uuid(), revision: z.number().int().min(1) });

/**
 * «Да, посадить» из подсказки «это резерв?»: обычная посадка (`crm_reservation_command`
 * 'seat') — права, рабочая станция, журнал и опоздание решает база. `late` — ответ хостес
 * на вопрос об опоздании больше 15 минут (без вопроса — не передаётся). `lateMin` — что
 * записала база.
 */
export async function seatFromAlert(
  m: Pick<OrderMatchAlert, "reservationId" | "revision">,
  late?: boolean,
): Promise<ActionResult<{ revision: number; lateMin: number | null }>> {
  return actionResult(async () => {
    const { reservationId, revision } = seatAlertSchema.parse({ reservationId: m.reservationId, revision: m.revision });
    const [{ venueId }, user] = await Promise.all([stationVenue(), getCachedUser()]);
    if (!user) throw new Error("Войдите заново");
    const { data, error } = await (await createClient()).rpc("crm_reservation_command", {
      p_venue: venueId,
      p_action: "seat",
      p_id: reservationId,
      p_revision: revision,
      p_request: seatAlertRequest(reservationId, revision, user.id),
      p_input: typeof late === "boolean" ? { late } : {},
    });
    if (error) throw new Error(error.message);
    const out = z.object({ revision: z.number().int(), lateMin: z.number().int().nullable().optional() }).parse(data);
    return { revision: out.revision, lateMin: out.lateMin ?? null };
  }, "Не удалось посадить гостей");
}
