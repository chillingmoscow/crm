import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import { businessDate } from "./time";

/**
 * Рабочая дата заведения сейчас — та же, что считает база (`crm_hall_clock`):
 * часовой пояс из настроек продаж, иначе из заведения, иначе Москва; начало
 * дня — из настроек продаж, иначе 9 часов. Вызывать только после проверки
 * доступа к заведению: настройки читаются service-role клиентом.
 */
export async function venueBusinessDateNow(venueId: string): Promise<string> {
  const admin = createAdminClient();
  const [{ data: venue }, { data: settings }] = await Promise.all([
    admin.from("venues").select("timezone").eq("id", venueId).maybeSingle(),
    asLooseDb(admin).from<{ timezone: string | null; day_start_hour: number | null }>("sales_settings").select("timezone, day_start_hour").eq("venue_id", venueId).maybeSingle(),
  ]);
  const timezone = settings?.timezone ?? venue?.timezone ?? "Europe/Moscow";
  const dayStart = settings?.day_start_hour ?? 9;
  return businessDate(new Date().toISOString(), timezone, dayStart);
}
