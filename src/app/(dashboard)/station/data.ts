import "server-only";

import { mapHallDay } from "@/lib/hall/map";
import type { TaskOccurrence } from "@/lib/schedule/tasks";
import { readTaskOccurrences } from "@/lib/schedule/task-occurrences";
import { asLooseDb } from "@/lib/supabase/loose";
import { createClient, getCachedPermissions, getCachedUser } from "@/lib/supabase/server";
import { reservationsBlockData, type ReservationsBlockData } from "@/lib/workstation/home-reservations";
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

