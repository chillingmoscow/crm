"use server";

import { actionResult, type ActionResult } from "@/lib/actions/result";
import type { ReservationsBlockData } from "@/lib/workstation/home-reservations";

import {
  loadMetricsBlock,
  loadReservationsBlock,
  loadShiftBlock,
  loadTasksBlock,
  type MetricsBlockData,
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
