import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";

/** Пересчёт метрик и статусов гостей заведения целиком (только сервер). */
export async function refreshVenueGuestMetrics(venueId: string): Promise<number> {
  const r = await asLooseDb(createAdminClient()).rpc(
    "crm_guest_metrics_refresh",
    { p_venue: venueId, p_guests: null },
  );
  if (r.error) throw new Error(r.error.message);
  return Number(r.data ?? 0);
}

/**
 * Суточный шаг обработчика: одно заведение, у которого полный пересчёт старше
 * 20 часов или не было. Ошибка не бросается — уходит в лог и в `error`.
 */
export async function refreshDueGuestMetrics(): Promise<{
  venues: number;
  guests: number;
  error?: string;
}> {
  try {
    const due = await asLooseDb(createAdminClient()).rpc(
      "crm_guest_metrics_due",
    );
    if (due.error) throw new Error(due.error.message);
    const venue = Array.isArray(due.data) ? (due.data[0] as string) : undefined;
    if (!venue) return { venues: 0, guests: 0 };
    const guests = await refreshVenueGuestMetrics(venue);
    return { venues: 1, guests };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error("[guest-metrics]", error);
    return { venues: 0, guests: 0, error };
  }
}
