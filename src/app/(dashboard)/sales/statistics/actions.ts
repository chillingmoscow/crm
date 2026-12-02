"use server";
import { z } from "zod";
import {
  createClient,
  getCachedPermissionChecker,
  getCachedActiveAccountId,
} from "@/lib/supabase/server";
import { asLooseDb } from "@/lib/supabase/loose";
import { actionResult } from "@/lib/actions/result";
import { loadSales } from "../shifts/actions";
import type { SalesData } from "@/lib/sales/types";
import type { StatisticsReport } from "@/lib/sales/statistics-reports";
import { processStatisticsReport } from "@/lib/sales/statistics-sync";
import { MAX_REFRESH_MONTHS, monthsBetween } from "@/lib/sales/statistics-period";
export type StatisticsData = SalesData & {
  reports: StatisticsReport[];
  reportsConfigured: boolean;
};
async function loadStatisticsImpl(): Promise<StatisticsData> {
  const data = await loadSales();
  const db = asLooseDb(await createClient());
  const [reports, config] = await Promise.all([
    db
      .from<StatisticsReport[]>("sales_month_reports")
      .select(
        "id,venue_id,month,kind,metrics,period_start,period_end,through_date,synced_at,state,last_error",
      )
      .eq("venue_id", data.venueId)
      .order("month", { ascending: false })
      .order("kind")
      .range(0, 999),
    db
      .from<{ enabled: boolean }>("sales_statistics_sources")
      .select("enabled")
      .eq("venue_id", data.venueId)
      .maybeSingle(),
  ]);
  if (reports.error || config.error)
    throw new Error("Не удалось загрузить месячные отчёты");
  const allReports = reports.data ?? [];
  for (let start = 1000; allReports.length === start; start += 1000) {
    const next = await db
      .from<StatisticsReport[]>("sales_month_reports")
      .select(
        "id,venue_id,month,kind,metrics,period_start,period_end,through_date,synced_at,state,last_error",
      )
      .eq("venue_id", data.venueId)
      .order("month", { ascending: false })
      .order("kind")
      .range(start, start + 999);
    if (next.error) throw new Error("Не удалось загрузить все месячные отчёты");
    allReports.push(...(next.data ?? []));
  }
  const activeVenue = await db.rpc("get_active_venue_id");
  if (activeVenue.error || activeVenue.data !== data.venueId)
    throw new Error("Заведение изменилось. Обновите страницу");
  return {
    ...data,
    reports: allReports,
    reportsConfigured: config.data?.enabled ?? false,
  };
}
/** Отчёты Quick Resto за период: все месяцы ставятся в очередь одной командой. */
async function requestStatisticsPeriodImpl(
  from: string,
  to: string,
  venueId: string,
) {
  z.string().uuid().parse(venueId);
  const month = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/);
  month.parse(from);
  month.parse(to);
  if (from > to) throw new Error("Начало периода позже конца");
  if (monthsBetween(from, to).length > MAX_REFRESH_MONTHS)
    throw new Error(
      `За один раз можно обновить не больше ${MAX_REFRESH_MONTHS} месяцев`,
    );
  if (
    !(await getCachedPermissionChecker())("sales.sync_shifts") ||
    !(await getCachedActiveAccountId())
  )
    throw new Error("Нет доступа к обновлению статистики");
  const db = asLooseDb(await createClient());
  const venue = await db.rpc("get_active_venue_id");
  if (venue.error || !venue.data) throw new Error("Выберите заведение");
  if (venue.data !== venueId)
    throw new Error("Заведение изменилось. Обновите страницу");
  const r = await db.rpc("sales_request_month_range", {
    p_from: from + "-01",
    p_to: to + "-01",
    p_expected_venue: venueId,
  });
  if (r.error) throw new Error(r.error.message);
  const queued = r.data as { months: number; reports: number } | null;
  if (!queued || !queued.reports)
    throw new Error("В этом периоде пока нет завершённых рабочих дней");
  // Первые отчёты считаем сразу, остальные берёт очередь (cron), страница
  // сама подтягивает результат.
  const started = Date.now();
  for (let i = 0; i < 3 && Date.now() - started < 8000; i++) {
    const next = await processStatisticsReport(String(venue.data));
    if (next.idle) break;
  }
  return { months: Number(queued.months), reports: Number(queued.reports) };
}

async function exportStatisticsImpl(
  venueId: string,
): Promise<StatisticsData> {
  z.string().uuid().parse(venueId);
  if (!(await getCachedPermissionChecker())("sales.export_shifts"))
    throw new Error("Нет доступа к экспорту статистики");
  const data = await loadStatisticsImpl();
  if (data.venueId !== venueId)
    throw new Error("Заведение изменилось. Обновите страницу");
  return data;
}

// Действия возвращают ошибку текстом, а не исключением: в рабочей сборке Next.js
// заменяет текст брошенного исключения английской заглушкой (см. lib/actions/result).
export async function loadStatistics() {
  return actionResult(() => loadStatisticsImpl(), "Не удалось загрузить статистику");
}
export async function requestStatisticsPeriod(
  from: string,
  to: string,
  venueId: string,
) {
  return actionResult(
    () => requestStatisticsPeriodImpl(from, to, venueId),
    "Не удалось запросить отчёты",
  );
}
export async function exportStatistics(venueId: string) {
  return actionResult(
    () => exportStatisticsImpl(venueId),
    "Не удалось выгрузить статистику",
  );
}
