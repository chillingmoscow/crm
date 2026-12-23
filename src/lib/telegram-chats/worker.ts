import "server-only";
import { loadTelegramBot } from "@/lib/integrations/telegram-bot";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import { runChatChecks, type CheckOptions } from "./check";

/**
 * Кто в каких рабочих чатах: тик `/api/cron/candidates` и кнопки «Проверить
 * сейчас» (`accountId` + `force`). Права вызывающего проверяет вызывающий.
 */
export function processChatChecks(opts: CheckOptions): Promise<{ checked: number }> {
  return runChatChecks(asLooseDb(createAdminClient()), loadTelegramBot, opts);
}
