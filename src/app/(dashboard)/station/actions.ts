"use server";

import { z } from "zod";

import { actionResult, type ActionResult } from "@/lib/actions/result";
import { hookahRightText } from "@/lib/hall/hookah";
import { asLooseDb } from "@/lib/supabase/loose";
import { createClient, getCachedUser } from "@/lib/supabase/server";
import { seatAlertRequest } from "@/lib/hall/request-key";
import { parseHallAlerts, type HallAlertKind, type HallAlerts, type OrderMatchAlert, type PaidAlert } from "@/lib/hall/alerts";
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
 * Напоминания станции из «Резервов» (кальян к приходу, 485; «это резерв?», 487): когда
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
    if (error) throw new Error(hookahRightText(error.message));
  }, "Не удалось отметить");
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

/** «Закрыть стол» из напоминания «стол рассчитан» — обычное закрытие (`crm_reservation_command` 'finish'). */
export async function finishFromAlert(
  m: Pick<PaidAlert, "reservationId" | "revision">,
): Promise<ActionResult<{ revision: number }>> {
  return actionResult(async () => {
    const { reservationId, revision } = seatAlertSchema.parse({ reservationId: m.reservationId, revision: m.revision });
    const [{ venueId }, user] = await Promise.all([stationVenue(), getCachedUser()]);
    if (!user) throw new Error("Войдите заново");
    const { data, error } = await (await createClient()).rpc("crm_reservation_command", {
      p_venue: venueId,
      p_action: "finish",
      p_id: reservationId,
      p_revision: revision,
      p_request: seatAlertRequest(reservationId, revision, user.id, "finish"),
      p_input: {},
    });
    if (error) throw new Error(error.message);
    return z.object({ revision: z.number().int() }).parse(data);
  }, "Не удалось закрыть стол");
}

/** «Отменить» в уведомлении после «Да, посадить» и «Закрыть стол» — как в «Резервах» (`revert`). */
export async function undoFromAlert(m: { reservationId: string; revision: number }): Promise<ActionResult> {
  return actionResult(async () => {
    const { reservationId, revision } = seatAlertSchema.parse(m);
    const [{ venueId }, user] = await Promise.all([stationVenue(), getCachedUser()]);
    if (!user) throw new Error("Войдите заново");
    const { error } = await (await createClient()).rpc("crm_reservation_command", {
      p_venue: venueId,
      p_action: "revert",
      p_id: reservationId,
      p_revision: revision,
      p_request: seatAlertRequest(reservationId, revision, user.id, "revert"),
      p_input: {},
    });
    if (error) throw new Error(error.message);
  }, "Не удалось отменить");
}
