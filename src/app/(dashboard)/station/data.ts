import "server-only";

import { mapHallDay } from "@/lib/hall/map";
import type { TaskOccurrence } from "@/lib/schedule/tasks";
import { readTaskOccurrences } from "@/lib/schedule/task-occurrences";
import { loadFirstShiftIds } from "@/lib/schedule/first-shift-server";
import { asLooseDb } from "@/lib/supabase/loose";
import { type AmountRoundingScale } from "@/lib/format/amount";
import { getActiveAccountAmountRoundingScale } from "@/lib/settings/account";
import { createClient, getCachedActiveAccountId, getCachedPermissions, getCachedUser } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { plannedNote, payoutRows, type StationPayoutRow } from "@/lib/workstation/home-payouts";
import { metricsSummary, type DayMetrics, type StationMetricsRaw } from "@/lib/workstation/home-metrics";
import { reservationsBlockData, type ReservationsBlockData } from "@/lib/workstation/home-reservations";
import { shiftRows, shiftSummary, type ShiftRow, type ShiftSummary, type StationShiftRaw } from "@/lib/workstation/home-shift";
import { summarizeTasks } from "@/lib/workstation/home-tasks";
import { stationDay, stationVenue } from "@/lib/workstation/station-day";

/**
 * Данные блоков главной станции: первая отрисовка (страница) и обновление
 * (`actions.ts`) читают одно и то же.
 */

export async function loadReservationsBlock(): Promise<ReservationsBlockData> {
  const { venueId } = await stationVenue();
  const supabase = asLooseDb(await createClient());
  // p_date = null — сегодняшний рабочий день заведения по часам базы.
  const { data, error } = await supabase.rpc("crm_hall_day", { p_venue: venueId, p_date: null });
  if (error) throw new Error(error.message);
  return reservationsBlockData(mapHallDay(data));
}

export type TasksBlockData = {
  businessDate: string;
  timezone: string;
  done: number;
  total: number;
  rows: TaskOccurrence[];
  /** Для отчёта задачи (`TaskReport`): кто вошёл и его права. */
  userId: string;
  permissions: string[];
};

export async function loadTasksBlock(): Promise<TasksBlockData> {
  const [day, user, permissions, client] = await Promise.all([
    stationDay(),
    getCachedUser(),
    getCachedPermissions(),
    createClient(),
  ]);
  if (!user) throw new Error("Войдите в аккаунт");
  const db = asLooseDb(client);
  // Пользовательский клиент: задачи заведения открывает право schedule.review (RLS).
  const result = await readTaskOccurrences(() =>
    db
      .from<TaskOccurrence[]>("schedule_task_occurrences")
      .select("*")
      .eq("venue_id", day.venueId)
      .eq("business_date", day.businessDate),
  );
  if (result.error) throw new Error("Не удалось загрузить задачи");
  const summary = summarizeTasks(result.data ?? []);
  return {
    businessDate: day.businessDate,
    timezone: day.timezone,
    ...summary,
    userId: user.id,
    permissions,
  };
}

export type MetricsBlockData = {
  metrics: DayMetrics;
  /** Пояс заведения: «данные на HH:MM» по его часам. */
  timezone: string;
  /** «+20% к прошлой пятнице»; null — сравнивать не с чем. */
  comparison: string | null;
  /** «Округление сумм» аккаунта. */
  scale: AmountRoundingScale;
};

export async function loadMetricsBlock(): Promise<MetricsBlockData> {
  const [client, scale, day] = await Promise.all([createClient(), getActiveAccountAmountRoundingScale(), stationDay()]);
  // Пользовательский клиент: функция сама берёт заведение и рабочий день сессии станции.
  const { data, error } = await asLooseDb(client).rpc("station_home_metrics", {});
  if (error) throw new Error(error.message);
  return { ...metricsSummary(data as StationMetricsRaw | null), scale, timezone: day.timezone };
}

export type ShiftBlockData = {
  rows: ShiftRow[];
  /** Плитка «На смене»: сколько пришло, опоздало и ещё не пришло. */
  summary: ShiftSummary;
  /** Пояс заведения: «данные на HH:MM» по его часам. */
  timezone: string;
};

export async function loadShiftBlock(): Promise<ShiftBlockData> {
  const [client, day, accountId] = await Promise.all([
    createClient(),
    stationDay(),
    // Нужен только отметке первой смены: без него блок показывается как прежде.
    getCachedActiveAccountId().catch(() => null),
  ]);
  const { data, error } = await asLooseDb(client).rpc("station_home_shift", {});
  if (error) throw new Error(error.message);
  // Статусы считаются на сервере в момент чтения: блок перечитывает себя раз в минуту.
  const raw = (data as StationShiftRaw[] | null) ?? [];
  const firstShifts = accountId
    ? await loadFirstShiftIds({
        accountId,
        venueId: day.venueId,
        userIds: raw.flatMap((p) => (p.userId ? [p.userId] : [])),
        today: day.businessDate,
        timezone: day.timezone,
      })
    : [];
  const now = new Date();
  return { rows: shiftRows(raw, now, day.timezone, firstShifts), summary: shiftSummary(raw, now), timezone: day.timezone };
}

export type PayoutsBlockData = {
  rows: StationPayoutRow[];
  /** «Округление сумм» аккаунта. */
  scale: AmountRoundingScale;
  /** Пояс заведения: «Отдано HH:MM» по его часам. */
  timezone: string;
  /** Подпись ещё не выданных строк (`plannedNote`), на момент чтения. */
  plannedNote: string;
};

export async function loadPayoutsBlock(): Promise<PayoutsBlockData> {
  const [client, scale, day] = await Promise.all([createClient(), getActiveAccountAmountRoundingScale(), stationDay()]);
  const [payouts, settings] = await Promise.all([
    // Пользовательский клиент: функция сама берёт заведение и рабочий день сессии станции
    // и проверяет право payroll.hand_out.
    asLooseDb(client).rpc("station_home_payouts", {}),
    // Автовыдача в 14:00 — только для заведения станции (подтверждено сессией в
    // stationDay); настройки выплат станции не видны, читает служебный клиент.
    asLooseDb(createAdminClient())
      .from<{ auto_issue: boolean | null }>("payroll_payout_settings")
      .select("auto_issue")
      .eq("venue_id", day.venueId)
      .maybeSingle(),
  ]);
  if (payouts.error) throw new Error(payouts.error.message);
  if (settings.error) throw new Error("Не удалось загрузить настройки выплат");
  return {
    rows: payoutRows(payouts.data),
    scale,
    timezone: day.timezone,
    plannedNote: plannedNote(settings.data?.auto_issue === true, new Date(), day.timezone, day.businessDate),
  };
}
