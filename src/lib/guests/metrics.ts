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
 * Пересчёт статусов нескольких гостей заведения после события (объединение гостей,
 * посадка, закрытие стола или их отмена в «Резервах»). Зовётся после того, как основное
 * действие прошло: сбой только в лог `[guest-metrics]`, действие не ломает — статус
 * догонит следующий полный пересчёт.
 */
export async function refreshGuestMetricsQuietly(
  venueId: string,
  guestIds: (string | null | undefined)[],
): Promise<void> {
  const ids = [...new Set(guestIds.filter((id): id is string => !!id))];
  if (!ids.length) return;
  try {
    const r = await asLooseDb(createAdminClient()).rpc(
      "crm_guest_metrics_refresh",
      { p_venue: venueId, p_guests: ids },
    );
    if (r.error) throw new Error(r.error.message);
  } catch (e) {
    console.error(
      "[guest-metrics]",
      e instanceof Error ? e.message : String(e),
    );
  }
}

/**
 * Суточный шаг обработчика: одно заведение, у которого полный пересчёт старше
 * 20 часов или не было. Ошибка не бросается — уходит в лог и в `error`; сбойное
 * заведение отмечается (`crm_guest_metrics_failed`) и час не берётся в очередь,
 * чтобы не держать остальные.
 */
export async function refreshDueGuestMetrics(): Promise<{
  venues: number;
  guests: number;
  error?: string;
}> {
  const db = asLooseDb(createAdminClient());
  let venue: string | undefined;
  try {
    const due = await db.rpc("crm_guest_metrics_due");
    if (due.error) throw new Error(due.error.message);
    venue = Array.isArray(due.data) ? (due.data[0] as string) : undefined;
    if (!venue) return { venues: 0, guests: 0 };
    const guests = await refreshVenueGuestMetrics(venue);
    return { venues: 1, guests };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error("[guest-metrics]", venue ?? "", error);
    if (venue) {
      const f = await db
        .rpc("crm_guest_metrics_failed", { p_venue: venue, p_error: error })
        .then(
          (r) => r.error?.message,
          (x: unknown) => (x instanceof Error ? x.message : String(x)),
        );
      if (f) console.error("[guest-metrics] отметка сбоя:", f);
    }
    return { venues: 0, guests: 0, error };
  }
}
