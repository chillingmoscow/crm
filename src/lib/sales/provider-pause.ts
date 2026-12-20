import "server-only";

import type { LooseDb } from "@/lib/supabase/loose";

/**
 * Общая пауза подключения Quick Resto после 429 (`sales_settings.provider_retry_at`): другие
 * полосы и шаги её тоже соблюдают. Прежнюю, более длинную паузу не сокращаем. Две записи
 * вместо `or`: прод-PostgREST 12.2 ломается на PATCH с `or`. `tag` — префикс строки лога
 * («[guest-qr-stats]»).
 */
export async function pauseProvider(db: LooseDb, accountId: string, ms: number, tag: string): Promise<void> {
  const until = new Date(Date.now() + ms).toISOString();
  for (const query of [
    db
      .from("sales_settings")
      .update({ provider_retry_at: until })
      .eq("account_id", accountId)
      .is("provider_retry_at", null),
    db
      .from("sales_settings")
      .update({ provider_retry_at: until })
      .eq("account_id", accountId)
      .lt("provider_retry_at", until),
  ]) {
    const { error } = await query;
    if (error) console.error(`${tag} не удалось записать паузу Quick Resto:`, error.message);
  }
}
