import "server-only";

import { z } from "zod";
import { createClient } from "@/lib/supabase/server";

/** Текст отказа workstation_list управляющему с ограниченной ролью (или без права). */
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

export type WorkstationRequest = {
  requestId: string;
  name: string;
  ip: string | null;
  createdAt: string;
};

/** Право и «не ограниченная роль» проверяет сама функция: отказ приходит русским текстом. */
export async function readWorkstations(venueId: string): Promise<WorkstationRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("workstation_list", { p_venue: idSchema.parse(venueId) });
  if (error) throw new Error(error.message);
  return (Array.isArray(data) ? data : []) as unknown as WorkstationRow[];
}
