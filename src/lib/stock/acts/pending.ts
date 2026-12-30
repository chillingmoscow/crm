import type { LooseDb } from "../../supabase/loose.ts";
import type { ActKind } from "./form.ts";
import { isActInProgress } from "./processing.ts";

/**
 * Статусы актов, ждущих ответственного: и «Проводится» — проведение, прерванное сбоем
 * Quick Resto, не закончено, пока его не повторят или не доведёт сверка.
 */
export const PENDING_ACT_STATUSES = ["saved", "send_failed", "send_unknown", "pending", "posting"] as const;

export type PendingActs = { count: number; oldestAt: string | null };
/** Ждут проведения по видам — бейджи меню. */
export type PendingActCounts = Record<ActKind, number>;
export const NO_PENDING_ACTS: PendingActCounts = { writeoff: 0, cooking: 0, processing: 0, supply: 0 };
/** Событие окна: акты перечитаны после действия — бейджи меню перечитывают свои числа. */
export const STOCK_ACTS_CHANGED_EVENT = "stock-acts:changed";

export function isPendingAct(status: string): boolean {
  return (PENDING_ACT_STATUSES as readonly string[]).includes(status);
}

/** Можно ли провести акт сейчас: он уже в Quick Resto и не проводится сам. */
export function canPostNow(card: { status: string; autoPost: boolean; lastError: string | null }): boolean {
  return (card.status === "pending" || card.status === "posting") && !isActInProgress(card);
}

/**
 * Сколько актов вида ждут проведения и когда оформлен самый старый — для плашек раздела и
 * главной, отметок в меню. Читается под RLS: все акты вида видит только тот, кто его проводит,
 * поэтому право (`ACT_PERMISSIONS[kind].post`) проверяет вызывающий.
 */
export async function readPendingActs(db: LooseDb, venueId: string, kind: ActKind): Promise<PendingActs> {
  const r = await db
    .from<Array<{ occurred_at: string }>>("stock_acts")
    .select("occurred_at", { count: "exact" })
    .eq("venue_id", venueId)
    .eq("kind", kind)
    .in("status", [...PENDING_ACT_STATUSES])
    // Переработка проводится сама: человека она ждёт, только если отменена или не получилась.
    .or("auto_post_by.is.null,last_error.not.is.null")
    .order("occurred_at", { ascending: true })
    .limit(1);
  if (r.error) throw new Error(r.error.message);
  return { count: r.count ?? 0, oldestAt: r.data?.[0]?.occurred_at ?? null };
}

/** Первое число месяца, на который момент приходится по поясу заведения: `2026-11-01`. */
export function zonedMonth(at: string, timezone: string): string {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
  return `${day.slice(0, 7)}-01`;
}
