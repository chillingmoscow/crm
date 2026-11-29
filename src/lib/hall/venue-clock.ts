import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Рабочая дата заведения сейчас — её считает база (`crm_venue_business_date` →
 * `private.crm_venue_today`, миграции 431/432): то же «сегодня», что у «Зала» и
 * гостей, без второй копии правила в коде. Вызывать только после проверки доступа к
 * заведению: функция доступна только service-role клиенту.
 */
export async function venueBusinessDateNow(venueId: string): Promise<string> {
  const { data, error } = await createAdminClient().rpc("crm_venue_business_date", { p_venue: venueId });
  if (error || typeof data !== "string") throw new Error("Не удалось узнать рабочую дату заведения");
  return data;
}
