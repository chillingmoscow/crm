import type { LooseDb } from "../supabase/loose.ts";
import type { TelegramBot } from "../integrations/telegram-bot.ts";
import { MESSAGE_MARKER } from "./chat-invites-message.ts";

type IssuedLink = { id: string; chat_id: string; detail: string | null };

/** Telegram сам говорит, что такой ссылки или чата нет: отзывать больше нечего. */
const GONE = /INVITE_HASH_(EXPIRED|INVALID|EMPTY)|invite link not found|chat not found|CHAT_INVALID|CHAT_ID_INVALID/i;
/** Ответ «не сейчас»: повтор может пройти. */
const TRANSIENT = /too many requests|retry after|internal|bad gateway|timeout/i;

/**
 * Отзывает ссылки-приглашения в Telegram-чаты, выданные сотруднику раньше
 * (найм, добавление, восстановление), и убирает их из журнала: по старым
 * кнопкам больше нельзя вступить, а в карточке видны только новые ссылки.
 * Из журнала ссылка уходит, только когда она точно мертва: Telegram подтвердил
 * отзыв или ответил, что такой ссылки или чата нет. Остальные остаются, чтобы
 * их отозвали позже (`kept`; из них `unconfirmed` — ответа нет, стоит повторить
 * скоро). `failed` — все, что отозвать не удалось.
 * Строки-отметки «сообщение отправлено» остаются: повтор старого задания
 * ничего не пришлёт заново. `chatId` — только ссылки этого чата.
 */
export async function revokeStaffChatInvites(
  db: LooseDb,
  bot: Pick<TelegramBot, "revokeChatInviteLink">,
  accountId: string,
  userId: string,
  chatId?: string,
): Promise<{ revoked: number; failed: number; kept: number; unconfirmed: number }> {
  const issued = await db
    .from<IssuedLink[]>("staff_telegram_actions")
    .select("id,chat_id,detail")
    .eq("account_id", accountId)
    .eq("user_id", userId)
    .eq("kind", "invite")
    .eq("result", "invited");
  if (issued.error) throw new Error(issued.error.message);
  const links = (issued.data ?? []).filter((row) => row.chat_id !== MESSAGE_MARKER && (!chatId || row.chat_id === chatId));
  let revoked = 0;
  let failed = 0;
  let unconfirmed = 0;
  const gone: string[] = [];
  for (const link of links) {
    // Не ссылка — отзывать нечего, строку убираем.
    if (!link.detail?.startsWith("https://t.me/")) {
      failed += 1;
      gone.push(link.id);
      continue;
    }
    try {
      const res = await bot.revokeChatInviteLink(link.chat_id, link.detail);
      if (res.ok) {
        revoked += 1;
        gone.push(link.id);
        continue;
      }
      if (res.uncertain || TRANSIENT.test(res.description ?? "")) unconfirmed += 1;
      else if (GONE.test(res.description ?? "")) gone.push(link.id);
    } catch {
      unconfirmed += 1;
    }
    failed += 1;
  }
  if (gone.length) {
    const removed = await db.from("staff_telegram_actions").delete().eq("account_id", accountId).in("id", gone);
    if (removed.error) throw new Error(removed.error.message);
  }
  return { revoked, failed, kept: links.length - gone.length, unconfirmed };
}
