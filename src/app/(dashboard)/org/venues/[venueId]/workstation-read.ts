import "server-only";

import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { normalizeHomeBlocks, type HomeBlockSetting } from "@/lib/workstation/home-blocks";

/** Текст отказа workstation_list без права управлять заведением (в том числе на станции). */
export const WORKSTATION_MANAGER_REFUSAL = "Нет права управлять рабочими станциями заведения";

const idSchema = z.string().uuid("Заведение не найдено");

export type WorkstationRow = {
  id: string;
  name: string;
  /** pending — создана, компьютер ещё не подключён кодом. */
  status: "pending" | "active" | "revoked" | "blocked";
  approvedBy: string | null;
  approvedAt: string | null;
  lastSeenAt: string | null;
  lastIp: string | null;
  /** Для заблокированной — причина: key_reuse, foreign_browser. */
  closeReason: string | null;
  activeUser: string | null;
  createdAt: string;
  /** Срок действующего кода подключения; `null` — кода нет или он истёк. Сам код не приходит. */
  codeExpiresAt: string | null;
};

/** Право в заведении проверяет сама функция: отказ приходит русским текстом. */
export async function readWorkstations(venueId: string): Promise<WorkstationRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("workstation_list", { p_venue: idSchema.parse(venueId) });
  if (error) throw new Error(error.message);
  return (Array.isArray(data) ? data : []) as unknown as WorkstationRow[];
}

/**
 * Блоки главного экрана станций заведения: сохранённый порядок, дополненный до всех
 * блоков (не настроено — все в порядке по умолчанию). Право проверяет функция базы.
 */
export async function readStationHome(venueId: string): Promise<HomeBlockSetting[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("station_home_blocks", { p_venue: idSchema.parse(venueId) });
  if (error) throw new Error(error.message);
  return normalizeHomeBlocks(data);
}

/**
 * «Звук при отметке прихода» на станциях заведения (миграция 478); не настроено —
 * включён. Право проверяет функция базы.
 */
export async function readCheckInSound(venueId: string): Promise<boolean> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("station_check_in_sound", { p_venue: idSchema.parse(venueId) });
  if (error) throw new Error(error.message);
  return data !== false;
}
