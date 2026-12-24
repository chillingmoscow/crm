import type { TelegramBot } from "../integrations/telegram-bot.ts";
import type { LooseDb } from "../supabase/loose.ts";

/** Строка журнала приглашений (`staff_telegram_actions`, `kind='invite'`). */
export async function recordInvite(
  db: LooseDb,
  a: { accountId: string; userId: string; eventKey: string; chatId: string; result: "invited" | "error"; detail: string | null },
) {
  const r = await db.from("staff_telegram_actions").upsert(
    { account_id: a.accountId, user_id: a.userId, kind: "invite", event_key: a.eventKey, chat_id: a.chatId, result: a.result, detail: a.detail },
    { onConflict: "account_id,event_key,chat_id" });
  if (r.error) throw new Error(r.error.message);
}

/**
 * Новая одноразовая ссылка в чат. A person banned in a chat cannot join by any
 * invite: Telegram answers "the link has expired". Bans are left by the old
 * Glide/n8n dismissals and by hand, so lift them first (only_if_banned: a member
 * or a stranger is not touched). Without a numeric Telegram ID there is nobody
 * to unban. Self-service never lifts a ban: only an invitation sent by a manager
 * (or at hiring) brings a removed person back.
 */
export async function issueInviteLink(
  db: LooseDb,
  bot: Pick<TelegramBot, "unbanChatMember" | "createChatInviteLink">,
  a: { accountId: string; userId: string; chatId: string; name: string; telegramId: string | null; eventKey: string;
    /** `false` — ссылку берёт сам сотрудник: бан в чате остаётся. */
    unban?: boolean },
): Promise<string> {
  if (a.unban !== false && a.telegramId && /^\d{1,15}$/.test(a.telegramId)) {
    const unban = await bot.unbanChatMember(a.chatId, Number(a.telegramId));
    if (!unban.ok) throw new Error(`Не удалось снять блокировку в чате: ${unban.description ?? "Telegram не ответил"}`);
  }
  const res = await bot.createChatInviteLink(a.chatId, a.name);
  const url = res.result?.invite_link;
  if (!res.ok || !url) throw new Error(res.description ?? "Telegram не создал ссылку");
  await recordInvite(db, { accountId: a.accountId, userId: a.userId, eventKey: a.eventKey, chatId: a.chatId, result: "invited", detail: url });
  return url;
}
