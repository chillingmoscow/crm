// «Убрать» у одного чата: всё, что идёт после проверки прав. База, бот и журнал
// передаются снаружи, поэтому порядок шагов проверяется без приложения.
import type { TelegramBot } from "../integrations/telegram-bot.ts";
import { revokeStaffChatInvites } from "../people/chat-invites-revoke.ts";
import { removeChats, type RemovalBot } from "../people/chat-removal.ts";
import { isProtectedMember, linkRevokeOutcome, NOT_UNBANNED, PROTECTED_MEMBER, removalErrorText } from "../people/termination-telegram.ts";
import type { LooseDb } from "../supabase/loose.ts";
import { blockChat, loadBlockedChats, unblockChat } from "./blocks.ts";
import { checkableTelegramId } from "./check.ts";

export const LINK_STILL_WORKS =
  "Telegram не подтвердил отмену ссылки-приглашения: по ней, возможно, ещё можно войти. Повторите";
export const STILL_BANNED = "Из чата убран, но Telegram не снял блокировку. Повторите";

export type RemovalAudit = (event: {
  actionCode: "staff.chats.removed" | "staff.chat_invites.not_revoked";
  /** Записать действие за тем, кто нажал; иначе — за системой. */
  byActor: boolean;
  details: Record<string, unknown>;
}) => Promise<unknown>;

type Bot = RemovalBot & Pick<TelegramBot, "revokeChatInviteLink">;

/**
 * Запрет → отзыв ссылок этого чата → исключение. Порядок важен: пока бот
 * убирает, сотрудник не должен взять новую ссылку или войти по старой.
 */
export async function removeFromOneChat(
  db: LooseDb,
  bot: Bot,
  { accountId, userId, chatId }: { accountId: string; userId: string; chatId: string },
  audit: RemovalAudit,
  now = Date.now(),
): Promise<{ linksLeft: number }> {
  const [member, chat, profile] = await Promise.all([
    db.from<{ id: string }>("user_venue_roles").select("id,venues!inner(account_id)")
      .eq("user_id", userId).eq("venues.account_id", accountId).limit(1).maybeSingle(),
    db.from<{ chat_id: string; title: string }>("telegram_chats").select("chat_id,title")
      .eq("account_id", accountId).eq("chat_id", chatId).is("archived_at", null).maybeSingle(),
    db.from<{ telegram_id: string | null }>("profiles").select("telegram_id").eq("id", userId).maybeSingle(),
  ]);
  if (member.error || !member.data) throw new Error("Сотрудник не найден");
  if (chat.error || !chat.data) throw new Error("Чат не найден");
  if (profile.error) throw new Error("Не удалось загрузить сотрудника");
  const telegramId = checkableTelegramId(profile.data?.telegram_id ?? null);
  if (!telegramId) throw new Error("В карточке нет Telegram ID: убирать некого");
  const title = chat.data.title || chatId;

  // Прошлое нажатие забанило, а разбанить не смогло: повтор должен это доделать, а не принять
  // наш же бан за «уже не состоит». Неудачные попытки после этого отметку не отменяют.
  const journal = await db
    .from<{ chat_id: string; result: string; detail: string | null }[]>("staff_telegram_actions")
    .select("chat_id,result,detail")
    .eq("account_id", accountId).eq("user_id", userId).eq("chat_id", chatId).eq("kind", "remove")
    .order("created_at", { ascending: false });
  if (journal.error) throw new Error(journal.error.message);
  const last = (journal.data ?? []).find((r) => r.result === "removed" || r.result === "absent" || r.detail === NOT_UNBANNED);

  const before = (await loadBlockedChats(db, accountId, userId)).get(chatId);
  const blockedAt = await blockChat(db, accountId, userId, chatId, new Date(now).toISOString());
  const links = linkRevokeOutcome(await revokeStaffChatInvites(db, bot, accountId, userId, chatId));
  if (links.left)
    await audit({ actionCode: "staff.chat_invites.not_revoked", byActor: false, details: { count: links.left } });

  const [outcome] = await removeChats(
    db,
    { accountId, userId, eventKey: `manual-remove:${userId}:${now}`, telegramId },
    bot,
    { chats: [{ chat_id: chatId, title }], previous: last?.detail === NOT_UNBANNED ? [last] : [] },
  );
  const removedAudit = (extra: Record<string, unknown> = {}) =>
    audit({ actionCode: "staff.chats.removed", byActor: true, details: { telegram_id: telegramId, chat_id: chatId, chat: title, ...extra } });
  const failure = (text: string) => new Error(links.pending ? `${text}. ${LINK_STILL_WORKS}` : text);

  if (outcome.detail === NOT_UNBANNED) {
    // Из чата человека уже нет — это тоже событие, хоть и неоконченное.
    await removedAudit({ still_banned: true });
    throw failure(STILL_BANNED);
  }
  if (outcome.result !== "removed" && outcome.result !== "absent") {
    if (await isOwnerOrAdmin(bot, chatId, Number(telegramId), outcome.detail)) {
      // Он остаётся в чате по правилам Telegram: снимаем только свой запрет, прежний возвращаем.
      if (before) await blockChat(db, accountId, userId, chatId, before);
      else await unblockChat(db, accountId, userId, chatId, blockedAt);
      throw failure(PROTECTED_MEMBER);
    }
    throw failure(removalErrorText(outcome.detail));
  }

  await removedAudit();
  if (links.pending) throw new Error(`Из чата убран. ${LINK_STILL_WORKS}`);
  return { linksLeft: links.left };
}

/** «USER_ADMIN_INVALID» Telegram отвечает и когда права потерял сам бот, поэтому переспрашиваем. */
async function isOwnerOrAdmin(bot: Bot, chatId: string, telegramUserId: number, detail: string | null): Promise<boolean> {
  if (isProtectedMember(detail)) return true;
  if (!/USER_ADMIN_INVALID/i.test(detail ?? "")) return false;
  const answer = await bot.getChatMember(chatId, telegramUserId).catch(() => null);
  const status = answer?.ok ? answer.result?.status : null;
  return status === "creator" || status === "administrator";
}
