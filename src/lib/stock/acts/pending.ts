import type { LooseDb } from "../../supabase/loose.ts";
import type { ActKind } from "./form.ts";

/**
 * Статусы актов, ждущих ответственного: и «Проводится» — проведение, прерванное сбоем
 * Quick Resto, не закончено, пока его не повторят или не доведёт сверка.
 */
export const PENDING_ACT_STATUSES = ["saved", "send_failed", "send_unknown", "pending", "posting"] as const;

export type PendingActs = { count: number; oldestAt: string | null };

export function isPendingAct(status: string): boolean {
  return (PENDING_ACT_STATUSES as readonly string[]).includes(status);
}

/**
 * Сколько актов вида ждут проведения и когда оформлен самый старый — для плашек раздела и
 * главной. Читается под RLS: все акты заведения видит только тот, кто проводит, поэтому
 * право `stock.post_acts` проверяет вызывающий.
 */
export async function readPendingActs(db: LooseDb, venueId: string, kind: ActKind): Promise<PendingActs> {
  const r = await db
    .from<Array<{ occurred_at: string }>>("stock_acts")
    .select("occurred_at", { count: "exact" })
    .eq("venue_id", venueId)
    .eq("kind", kind)
    .in("status", [...PENDING_ACT_STATUSES])
    .order("occurred_at", { ascending: true })
    .limit(1);
  if (r.error) throw new Error(r.error.message);
  return { count: r.count ?? 0, oldestAt: r.data?.[0]?.occurred_at ?? null };
}
