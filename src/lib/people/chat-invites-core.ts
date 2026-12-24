import type { LooseDb } from "../supabase/loose.ts";
import type { TelegramBot } from "../integrations/telegram-bot.ts";
import { chatsForRole, classifyChatMember, type ChatRow } from "../integrations/telegram-membership.ts";
import { buildInviteMessage, MESSAGE_MARKER, type InviteLink } from "./chat-invites-message.ts";
import { loadBlockedChats, unblockChat } from "../telegram-chats/blocks.ts";
import { issueInviteLink, recordInvite } from "./invite-link.ts";
import { normalizeTelegramId } from "./telegram-id.ts";
import { revokeStaffChatInvites } from "./chat-invites-revoke.ts";

type Journal = { chat_id: string; result: string; detail: string | null };

/**
 * Creates one-time invite links for the chats of the role and posts one message with
 * buttons to the invitations chat. Idempotent per (account, eventKey): links already
 * created are reused, and a message already sent is not sent again.
 * A chat where Telegram says the person already is gets no link; no answer means a link.
 * Throws when something is not confirmed, so the caller's job is retried.
 */
export async function runChatInvites(db: LooseDb, bot: TelegramBot | null, { accountId, userId, roleId, name, eventKey, allowPartial, authorizedAt, chatIds }: {
  accountId: string; userId: string; roleId: string | null; name: string; eventKey: string;
  /** Когда приглашение велели отправить: запрет новее него остаётся в силе. */
  authorizedAt: string;
  /** Send the links that succeeded (and list the failed chats) instead of retrying. */
  allowPartial: boolean;
  /** Только эти чаты: положены ли они сотруднику, проверил тот, кто ставил задание. */
  chatIds?: string[];
}) {
  if (!bot) throw new Error("Настройте Telegram-бота для приглашений в чаты");
  if (!bot.invitesChatId) throw new Error("Укажите чат для приглашений в настройках Telegram");

  const journal = await db.from<Journal[]>("staff_telegram_actions").select("chat_id,result,detail")
    .eq("account_id", accountId).eq("event_key", eventKey);
  if (journal.error) throw new Error(journal.error.message);
  const prior = new Map((journal.data ?? []).map(r => [r.chat_id, r]));
  if (prior.get(MESSAGE_MARKER)?.result === "invited") return;

  const record = (chatId: string, result: "invited" | "error", detail: string | null) =>
    recordInvite(db, { accountId, userId, eventKey, chatId, result, detail });

  const chatsRes = await db.from<ChatRow[]>("telegram_chats").select("chat_id,title,invite,role_ids,archived_at")
    .eq("account_id", accountId).order("title");
  if (chatsRes.error) throw new Error(chatsRes.error.message);
  const chats = chatIds
    ? (chatsRes.data ?? []).filter(c => c.invite && !c.archived_at && chatIds.includes(c.chat_id))
    : chatsForRole(chatsRes.data ?? [], roleId);
  /** Пока задание ждало, чат убрали в архив или выключили в него приглашения. */
  const closed = (chatIds ?? []).filter(id => !chats.some(c => c.chat_id === id))
    .map(id => chatsRes.data?.find(c => c.chat_id === id)?.title || id);
  const blocks = await loadBlockedChats(db, accountId, userId);
  const removedLater = (at: string | undefined) => !!at && Date.parse(at) > Date.parse(authorizedAt);
  /** Чаты, откуда человека убрали уже после того, как велели пригласить. */
  const skipped: string[] = [];

  let roleName: string | null = null;
  if (roleId) {
    // roles carry no account_id: a role is system-wide (venue_id null) or belongs to a venue of some account.
    const role = await db.from<{ name: string; venue_id: string | null }>("roles").select("name,venue_id").eq("id", roleId).maybeSingle();
    if (role.error) throw new Error(role.error.message);
    let inAccount = !!role.data;
    if (role.data?.venue_id) {
      const venue = await db.from<{ id: string }>("venues").select("id").eq("id", role.data.venue_id).eq("account_id", accountId).maybeSingle();
      if (venue.error) throw new Error(venue.error.message);
      inAccount = !!venue.data;
    }
    roleName = inAccount ? role.data?.name ?? null : null;
  }

  const profile = await db.from<{ telegram_id: string | null }>("profiles").select("telegram_id").eq("id", userId).maybeSingle();
  if (profile.error) throw new Error(profile.error.message);
  const telegramId = normalizeTelegramId(profile.data?.telegram_id);
  const telegramUserId = telegramId && /^\d{1,15}$/.test(telegramId) ? Number(telegramId) : null;

  /** Определённо состоит. Ошибка, лимит и любой неясный ответ — «нет»: ссылку готовим. */
  const isMember = async (chatId: string): Promise<boolean> => {
    if (telegramUserId === null) return false;
    try {
      if (classifyChatMember(await bot.getChatMember(chatId, telegramUserId)) !== "member") return false;
    } catch {
      return false;
    }
    const saved = await db.rpc("telegram_chat_membership_record", {
      p_account: accountId, p_person: userId, p_chat: chatId, p_status: "member", p_telegram_id: telegramId,
    });
    if (saved.error) console.error("[telegram-chats] record:", saved.error.message);
    return true;
  };

  const links: InviteLink[] = [];
  const already: string[] = [];
  const failures: Array<{ title: string; detail: string }> = [];
  for (const chat of chats) {
    const title = chat.title || chat.chat_id;
    if (removedLater(blocks.get(chat.chat_id))) { skipped.push(title); continue; }
    const existing = prior.get(chat.chat_id);
    try {
      const member = await isMember(chat.chat_id);
      const reused = existing?.result === "invited" ? existing.detail : null;
      // Ссылка прошлой попытки больше не нужна, а войти по ней мог бы кто-то другой.
      // Не вышло — остаётся в журнале: её отзовёт следующее приглашение или удаление из чата.
      if (member && reused) await revokeStaffChatInvites(db, bot, accountId, userId, chat.chat_id)
        .catch(e => console.error("[telegram-chats] revoke:", e instanceof Error ? e.message : "unknown"));
      // Новая ссылка заодно снимает бан в Telegram и пишется в журнал.
      const url = member ? null : reused || await issueInviteLink(db, bot, { accountId, userId, chatId: chat.chat_id, name, telegramId, eventKey });
      // Приглашение есть (или человек уже в чате) — снимаем и наш запрет; не раньше, иначе при сбое человек вернётся сам.
      await unblockChat(db, accountId, userId, chat.chat_id, authorizedAt);
      // Убрали, пока готовили: эту ссылку не отдаём.
      if (removedLater((await loadBlockedChats(db, accountId, userId)).get(chat.chat_id))) {
        await revokeStaffChatInvites(db, bot, accountId, userId, chat.chat_id);
        skipped.push(title);
        continue;
      }
      if (url) links.push({ title, url });
      else already.push(title);
    } catch (e) {
      const detail = e instanceof Error ? e.message.slice(0, 300) : "Ошибка Telegram";
      await record(chat.chat_id, "error", detail).catch(() => undefined);
      failures.push({ title, detail });
    }
  }
  // Early attempts retry on a transient blip; later ones send what exists and name the failed chats.
  if (failures.length && !allowPartial)
    throw new Error(`Не удалось создать приглашения: ${failures.map(f => `${f.title}: ${f.detail}`).join("; ")}`);

  const message = buildInviteMessage(name, roleName, links, failures.map(f => f.title), { unbanned: telegramUserId !== null, skipped, already, closed });
  const sent = await bot.sendMessage(bot.invitesChatId, message.text, message.buttons);
  if (!sent.ok) throw new Error(sent.description ?? "Telegram не подтвердил отправку приглашений");
  await record(MESSAGE_MARKER, "invited", null);
}
