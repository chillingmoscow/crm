"use server";

import { z } from "zod";
import { actionResult, type ActionResult } from "@/lib/actions/result";
import { createClient } from "@/lib/supabase/server";
import { HOME_BLOCKS, normalizeHomeBlocks, type HomeBlockSetting } from "@/lib/workstation/home-blocks";
import { readCheckInSound, readStationHome, readWorkstations, type WorkstationRow } from "./workstation-read";

const idSchema = z.string().uuid("Заведение не найдено");
const stationSchema = z.string().uuid("Станция не найдена");
const nameSchema = z.string().trim().min(1, "Введите название станции").max(60, "Название — до 60 символов");

export type WorkstationCode = { code: string; expiresAt: string };

/** Ответ функций базы с кодом: `{ code, expiresAt }` и, для новой станции, `stationId`. */
function parseCode(data: unknown): WorkstationCode & { stationId?: string } {
  const row = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  if (typeof row.code !== "string" || typeof row.expiresAt !== "string") {
    throw new Error("Не удалось выдать код");
  }
  return {
    code: row.code,
    expiresAt: row.expiresAt,
    stationId: typeof row.stationId === "string" ? row.stationId : undefined,
  };
}

export async function listWorkstations(venueId: string): Promise<ActionResult<WorkstationRow[]>> {
  return actionResult(() => readWorkstations(venueId), "Не удалось загрузить рабочие станции");
}

/** Новая станция в статусе «ждёт подключения» и код для неё. Пользовательский клиент: право проверяет база. */
export async function createWorkstation(
  venueId: string,
  name: string,
): Promise<ActionResult<WorkstationCode & { stationId: string; stations: WorkstationRow[] }>> {
  return actionResult(async () => {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("workstation_create", {
      p_venue: idSchema.parse(venueId),
      p_name: nameSchema.parse(name),
    });
    if (error) throw new Error(error.message);
    const issued = parseCode(data);
    if (!issued.stationId) throw new Error("Не удалось создать станцию");
    return {
      stationId: issued.stationId,
      code: issued.code,
      expiresAt: issued.expiresAt,
      stations: await readWorkstations(venueId),
    };
  }, "Не удалось добавить станцию");
}

/** «Новый код»: для станции, которая ждёт подключения, потеряла ключ или заблокирована. */
export async function issueWorkstationCode(
  venueId: string,
  stationId: string,
): Promise<ActionResult<WorkstationCode & { stations: WorkstationRow[] }>> {
  return actionResult(async () => {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("workstation_new_code", {
      p_station: stationSchema.parse(stationId),
    });
    if (error) throw new Error(error.message);
    const issued = parseCode(data);
    return { code: issued.code, expiresAt: issued.expiresAt, stations: await readWorkstations(venueId) };
  }, "Не удалось выдать код");
}

export async function revokeWorkstation(
  venueId: string,
  stationId: string,
): Promise<ActionResult<WorkstationRow[]>> {
  return actionResult(async () => {
    const supabase = await createClient();
    const { error } = await supabase.rpc("workstation_revoke", {
      p_station: stationSchema.parse(stationId),
    });
    if (error) throw new Error(error.message);
    return readWorkstations(venueId);
  }, "Не удалось отозвать станцию");
}

const homeBlocksSchema = z
  .array(z.object({ block: z.enum(HOME_BLOCKS), enabled: z.boolean() }))
  .length(HOME_BLOCKS.length, "Неверный список блоков главного экрана")
  .refine((list) => new Set(list.map((b) => b.block)).size === list.length, "Неверный список блоков главного экрана");

export async function loadStationHome(venueId: string): Promise<ActionResult<HomeBlockSetting[]>> {
  return actionResult(() => readStationHome(venueId), "Не удалось загрузить главный экран");
}

/** Порядок и видимость блоков главного экрана станций заведения — список целиком. */
export async function saveStationHome(
  venueId: string,
  blocks: HomeBlockSetting[],
): Promise<ActionResult<HomeBlockSetting[]>> {
  return actionResult(async () => {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("station_home_set", {
      p_venue: idSchema.parse(venueId),
      p_blocks: homeBlocksSchema.parse(blocks),
    });
    if (error) throw new Error(error.message);
    return normalizeHomeBlocks(data);
  }, "Не удалось сохранить главный экран");
}

export async function loadCheckInSound(venueId: string): Promise<ActionResult<boolean>> {
  return actionResult(() => readCheckInSound(venueId), "Не удалось загрузить настройку звука");
}

/** «Звук при отметке прихода» на станциях заведения. */
export async function saveCheckInSound(venueId: string, on: boolean): Promise<ActionResult<boolean>> {
  return actionResult(async () => {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("station_check_in_sound_set", {
      p_venue: idSchema.parse(venueId),
      p_on: z.boolean().parse(on),
    });
    if (error) throw new Error(error.message);
    return data !== false;
  }, "Не удалось сохранить настройку звука");
}
