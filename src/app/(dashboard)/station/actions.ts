"use server";

import { actionResult, type ActionResult } from "@/lib/actions/result";
import { hookahRightText } from "@/lib/hall/hookah";
import { asLooseDb } from "@/lib/supabase/loose";
import { createClient } from "@/lib/supabase/server";
import { parseHallAlerts, type HallAlerts } from "@/lib/hall/alerts";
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

/** «Кальян к приходу» (485): когда пора, права и заведение решает база (`crm_hall_alerts`). */
export async function loadHallAlerts(): Promise<ActionResult<HallAlerts>> {
  return actionResult(async () => {
    const { venueId } = await stationVenue();
    const { data, error } = await asLooseDb(await createClient()).rpc("crm_hall_alerts", { p_venue: venueId });
    if (error) throw new Error(error.message);
    return parseHallAlerts(data);
  }, "Не удалось загрузить напоминания");
}

/** «Передал(а)»: напоминание уходит со всех вкладок станции (пульс раздела резервов). */
export async function ackHallAlert(reservationId: string): Promise<ActionResult> {
  return actionResult(async () => {
    const { venueId } = await stationVenue();
    const { error } = await asLooseDb(await createClient()).rpc("crm_hall_alert_ack", {
      p_venue: venueId, p_reservation: reservationId, p_kind: "hookah", p_order: null,
    });
    if (error) throw new Error(hookahRightText(error.message));
  }, "Не удалось отметить");
}
