"use server";

import { z } from "zod";
import { actionResult, type ActionResult } from "@/lib/actions/result";
import { createClient } from "@/lib/supabase/server";
import { readWorkstations, type WorkstationRequest, type WorkstationRow } from "./workstation-read";

const idSchema = z.string().uuid("Заведение не найдено");
const codeSchema = z.string().trim().regex(/^\d{4}$/, "Код — четыре цифры с экрана компьютера");

export async function listWorkstations(venueId: string): Promise<ActionResult<WorkstationRow[]>> {
  return actionResult(() => readWorkstations(venueId), "Не удалось загрузить рабочие станции");
}

// Подключение по запросу с компьютера убрано (миграция 451: станцию подключают кодом).
// Вкладку на «Добавить станцию» и «Новый код» переводит Task 6; до тех пор эти действия
// отвечают отказом, а не зовут удалённые функции базы.
const REQUEST_FLOW_GONE = "Подключение по запросу больше не работает: добавьте станцию и подключите её кодом";

export async function findWorkstationRequest(
  venueId: string,
  code: string,
): Promise<ActionResult<{ request: WorkstationRequest | null; error: string | null }>> {
  return actionResult(async () => {
    idSchema.parse(venueId);
    codeSchema.parse(code);
    throw new Error(REQUEST_FLOW_GONE);
  }, "Не удалось найти запрос");
}

export async function decideWorkstationRequest(
  venueId: string,
  requestId: string,
  approve: boolean,
  name: string,
): Promise<ActionResult<WorkstationRow[]>> {
  return actionResult(async () => {
    void requestId;
    void approve;
    void name;
    idSchema.parse(venueId);
    throw new Error(REQUEST_FLOW_GONE);
  }, "Не удалось обработать запрос");
}

export async function revokeWorkstation(
  venueId: string,
  stationId: string,
): Promise<ActionResult<WorkstationRow[]>> {
  return actionResult(async () => {
    const supabase = await createClient();
    const { error } = await supabase.rpc("workstation_revoke", {
      p_station: z.string().uuid("Станция не найдена").parse(stationId),
    });
    if (error) throw new Error(error.message);
    return readWorkstations(venueId);
  }, "Не удалось отозвать станцию");
}
