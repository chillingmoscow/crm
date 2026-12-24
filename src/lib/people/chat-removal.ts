// Removal from a given list of chats with its journal. No app imports: the dismissal
// (termination-io) and the single-chat removal share it, and it is testable as is.
import type { TelegramBot } from "../integrations/telegram-bot.ts";
import type { LooseDb } from "../supabase/loose.ts";
import { markRemovedFromChat } from "../telegram-chats/check.ts";
import { removeFromTelegramChats, type ChatOutcome } from "./termination-telegram.ts";

export type RemovalBot = Pick<TelegramBot, "getChatMember" | "banChatMember" | "unbanChatMember">;
export type RemovalTarget = {
  accountId: string;
  /** Journal identity: the profile id of a staff member, the payroll record id of a casual worker. */
  userId: string;
  eventKey: string;
  /** The ID snapshotted on the job, never the live profile. */
  telegramId: string | null;
};

/**
 * Removes the person from exactly these chats: a journal row per chat and the
 * membership mark. The outcomes are returned as is, the caller decides what they mean.
 */
export async function removeChats(db: LooseDb, job: RemovalTarget, bot: RemovalBot | null, { chats, previous, recheck = false, save }: {
  chats: Array<{ chat_id: string; title: string }>;
  previous: Array<{ chat_id: string; result: string; detail?: string | null }>;
  recheck?: boolean;
  save?: () => Promise<void>;
}) {
  const record = async (o: ChatOutcome) => {
    const saved = await db.from("staff_telegram_actions").upsert({
      account_id: job.accountId, user_id: job.userId, kind: "remove", event_key: job.eventKey,
      chat_id: o.chat_id, result: o.result, detail: o.detail, created_at: new Date().toISOString(),
    }, { onConflict: "account_id,event_key,chat_id" });
    if (saved.error) throw new Error(saved.error.message);
    // Сбой таблицы участия не должен останавливать увольнение: проверка потом поправит строку сама.
    if (o.result === "removed" || o.result === "absent")
      await markRemovedFromChat(db, job.accountId, job.userId, o.chat_id, job.telegramId)
        .catch((e) => console.error("[telegram-chats] removal:", e instanceof Error ? e.message : "unknown"));
  };
  const missing = async () => { throw new Error("Telegram не настроен"); };
  return removeFromTelegramChats({ configured: !!bot, telegramId: job.telegramId, chats, previous, recheck, transport: {
    getChatMember: bot ? bot.getChatMember : missing,
    banChatMember: bot ? bot.banChatMember : missing,
    unbanChatMember: bot ? bot.unbanChatMember : missing,
    record, save,
  } });
}
