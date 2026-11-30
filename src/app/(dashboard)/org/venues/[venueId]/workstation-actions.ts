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

/** `null` — запрос с таким кодом не найден или истёк (текст — в `error`). */
export async function findWorkstationRequest(
  venueId: string,
  code: string,
): Promise<ActionResult<{ request: WorkstationRequest | null; error: string | null }>> {
  return actionResult(async () => {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("workstation_request_find", {
      p_venue: idSchema.parse(venueId),
      p_code: codeSchema.parse(code),
    });
    if (error) throw new Error(error.message);
    const row = data as unknown as (WorkstationRequest & { error?: string }) | null;
    if (!row || row.error) return { request: null, error: row?.error ?? "Запрос с таким кодом не найден или истёк" };
    return { request: row, error: null };
  }, "Не удалось найти запрос");
}

export async function decideWorkstationRequest(
  venueId: string,
  requestId: string,
  approve: boolean,
  name: string,
): Promise<ActionResult<WorkstationRow[]>> {
  return actionResult(async () => {
    const supabase = await createClient();
    const trimmed = name.trim();
    if (approve && (trimmed.length < 1 || trimmed.length > 60)) {
      throw new Error("Название станции — от 1 до 60 символов");
    }
    const { error } = await supabase.rpc("workstation_request_decide", {
      p_request: z.string().uuid("Запрос не найден").parse(requestId),
      p_venue: idSchema.parse(venueId),
      p_approve: approve,
      p_name: trimmed,
    });
    if (error) throw new Error(error.message);
    return readWorkstations(venueId);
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
