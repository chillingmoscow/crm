import "server-only";

import { effectiveMetrics, type SalesDay } from "@/lib/sales/types";
import { asLooseDb } from "@/lib/supabase/loose";
import { createClient } from "@/lib/supabase/server";

import { CLOSED_SHIFT_MAX_AGE_DAYS, closedShiftText, lastClosedShift } from "./closed-shift-text";
import { getHomeContext } from "./context";
import { addDaysIso } from "./today";

/** Строка о последней закрытой смене под приветствием; `null` — нет права на продажи или данных. */
export async function loadClosedShiftLine(): Promise<string | null> {
  const ctx = await getHomeContext();
  if (!ctx || !ctx.permissions.has("sales.view_shifts")) return null;
  const { data, error } = await asLooseDb(await createClient())
    .from<Pick<SalesDay, "business_date" | "status" | "calculated" | "overrides">[]>("sales_days")
    .select("business_date,status,calculated,overrides")
    .eq("venue_id", ctx.venueId)
    .gte("business_date", addDaysIso(ctx.businessDay, -CLOSED_SHIFT_MAX_AGE_DAYS - 7))
    .lte("business_date", ctx.businessDay);
  if (error) throw new Error(error.message);
  const shift = lastClosedShift(
    (data ?? []).map((d) => ({
      date: d.business_date,
      turnover: effectiveMetrics(d).turnover,
      closed: d.status !== "preliminary",
    })),
    ctx.businessDay,
  );
  return shift && closedShiftText(shift, ctx.businessDay, ctx.calendarDay);
}
