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
const reportColumns =
  "id,venue_id,month,kind,metrics,period_start,period_end,through_date,synced_at,state,last_error";
/** Все месячные отчёты заведения: PostgREST отдаёт не больше 1000 строк за раз. */
async function fetchReports(
  db: ReturnType<typeof asLooseDb>,
  venueId: string,
): Promise<StatisticsReport[]> {
  const all: StatisticsReport[] = [];
  for (let start = 0; ; start += 1000) {
    const page = await db
      .from<StatisticsReport[]>("sales_month_reports")
      .select(reportColumns)
      .eq("venue_id", venueId)
      .order("month", { ascending: false })
      .order("kind")
      .range(start, start + 999);
    if (page.error) throw new Error("Не удалось загрузить месячные отчёты");
    all.push(...(page.data ?? []));
    if ((page.data?.length ?? 0) < 1000) break;
  }
  return all;
}
async function loadStatisticsImpl(): Promise<StatisticsData> {
  const data = await loadSales();
  const db = asLooseDb(await createClient());
  const [allReports, config] = await Promise.all([
    fetchReports(db, data.venueId),
    db
      .from<{ enabled: boolean }>("sales_statistics_sources")
      .select("enabled")
      .eq("venue_id", data.venueId)
      .maybeSingle(),
  ]);
  if (config.error) throw new Error("Не удалось загрузить месячные отчёты");
  const activeVenue = await db.rpc("get_active_venue_id");
  if (activeVenue.error || activeVenue.data !== data.venueId)
    throw new Error("Заведение изменилось. Обновите страницу");
  return {
    ...data,
    reports: allReports,
    reportsConfigured: config.data?.enabled ?? false,
  };
}
/** Только месячные отчёты — лёгкое перечитывание, пока очередь считает. */
async function loadStatisticsReportsImpl(venueId: string) {
  z.string().uuid().parse(venueId);
  if (!(await getCachedPermissionChecker())("sales.view_shifts"))
    throw new Error("Нет доступа к статистике");
  const db = asLooseDb(await createClient());
  const venue = await db.rpc("get_active_venue_id");
  if (venue.error || venue.data !== venueId)
    throw new Error("Заведение изменилось. Обновите страницу");
  return fetchReports(db, venueId);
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
  const queued = r.data as {
    months: number;
    reports: number;
    skipped: number;
  } | null;
  if (!queued || !queued.reports)
    throw new Error(
      queued?.skipped
        ? "Отчёты за этот период уже обновляются или только что обновились"
        : "В этом периоде пока нет завершённых рабочих дней",
    );
  // Очередь уже записана. Первые отчёты считаем сразу, но сбой этого шага
  // (лимит запросов Quick Resto и т. п.) не отменяет запрос: остальное
  // возьмёт очередь.
  try {
    const started = Date.now();
    for (let i = 0; i < 3 && Date.now() - started < 8000; i++) {
      const next = await processStatisticsReport(String(venue.data));
      if (next.idle) break;
    }
  } catch (e) {
    console.error(
      `[sales] отчёты периода: сразу посчитать не вышло: ${e instanceof Error ? e.message : "ошибка"}`,
    );
  }
  return {
    months: Number(queued.months),
    reports: Number(queued.reports),
    skipped: Number(queued.skipped ?? 0),
  };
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
export async function loadStatisticsReports(venueId: string) {
  return actionResult(
    () => loadStatisticsReportsImpl(venueId),
    "Не удалось обновить отчёты",
  );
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
