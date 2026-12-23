// «Мои рабочие чаты»: что положено вошедшему, где он состоит и ссылка для вступления.
// База и бот передаются снаружи, поэтому всё проверяется без приложения.
import type { TelegramBot } from "../integrations/telegram-bot.ts";
import type { ChatRow, MemberStatus } from "../integrations/telegram-membership.ts";
import { revokeStaffChatInvites } from "../people/chat-invites-revoke.ts";
import { issueInviteLink } from "../people/invite-link.ts";
import type { LooseDb } from "../supabase/loose.ts";
import { expectedChats, loadMemberships, loadPeople } from "./check.ts";

export type MyChat = {
  chatId: string;
  title: string;
  /** `null` — ещё не проверяли. */
  status: MemberStatus | null;
  checkedAt: string | null;
};

export type MyChats = {
  /** Числовой Telegram ID из профиля; иначе `null`. */
  telegramId: string | null;
  chats: MyChat[];
};

type Profile = { telegram_id: string | null; first_name: string | null; last_name: string | null };

async function readProfile(db: LooseDb, userId: string): Promise<{ telegramId: string | null; name: string }> {
  const { data, error } = await db.from<Profile>("profiles").select("telegram_id,first_name,last_name").eq("id", userId).maybeSingle();
  if (error) throw new Error(error.message);
  const id = data?.telegram_id?.trim() ?? "";
  return {
    telegramId: /^\d{1,15}$/.test(id) ? id : null,
    name: [data?.first_name, data?.last_name].filter(Boolean).join(" ") || "Сотрудник",
  };
}

/** Положенные чаты по тому же правилу, что и у проверки: все должности в организации. */
async function readExpected(db: LooseDb, accountId: string, userId: string): Promise<ChatRow[]> {
  const chats = await db
    .from<ChatRow[]>("telegram_chats")
    .select("chat_id,title,invite,role_ids,archived_at")
    .eq("account_id", accountId)
    .is("archived_at", null)
    .order("title");
  if (chats.error) throw new Error(chats.error.message);
  if (!chats.data?.length) return [];
  const [person] = await loadPeople(db, accountId, userId);
  return person ? expectedChats(chats.data, person.roleIds) : [];
}

export async function readMyChats(db: LooseDb, accountId: string, userId: string): Promise<MyChats> {
  const [{ telegramId }, expected, rows] = await Promise.all([
    readProfile(db, userId),
    readExpected(db, accountId, userId),
    loadMemberships(db, accountId, userId),
  ]);
  const known = new Map(rows.map((r) => [r.chat_id, r]));
  return {
    telegramId,
    chats: expected
      .map((c) => ({
        chatId: c.chat_id,
        title: c.title || c.chat_id,
        status: known.get(c.chat_id)?.status ?? null,
        checkedAt: known.get(c.chat_id)?.checked_at ?? null,
      }))
      .sort((a, b) => a.title.localeCompare(b.title, "ru")),
  };
}

/** Сколько чатов осталось: только точно «не состоит». */
export function countToJoin(chats: { status: MemberStatus | null }[]): number {
  return chats.filter((c) => c.status === "absent").length;
}

/**
 * Ссылка в свой чат: действующая из журнала, иначе новая. `fresh` — прежние
 * ссылки этого чата отозвать (ссылка одноразовая: использованная уже не откроется).
 */
export async function myChatLink(
  db: LooseDb,
  bot: Pick<TelegramBot, "unbanChatMember" | "createChatInviteLink" | "revokeChatInviteLink">,
  { accountId, userId, chatId, fresh }: { accountId: string; userId: string; chatId: string; fresh: boolean },
): Promise<string> {
  const { telegramId, name } = await readProfile(db, userId);
  if (!telegramId) throw new Error("Сначала подключите Telegram");
  const expected = await readExpected(db, accountId, userId);
  if (!expected.some((c) => c.chat_id === chatId)) throw new Error("Этого чата нет среди ваших рабочих чатов");

  if (fresh) {
    await revokeStaffChatInvites(db, bot, accountId, userId, chatId);
  } else {
    const issued = await db
      .from<{ detail: string | null }[]>("staff_telegram_actions")
      .select("detail")
      .eq("account_id", accountId)
      .eq("user_id", userId)
      .eq("chat_id", chatId)
      .eq("kind", "invite")
      .eq("result", "invited")
      .order("created_at", { ascending: false });
    if (issued.error) throw new Error(issued.error.message);
    const url = issued.data?.find((r) => r.detail?.startsWith("https://t.me/"))?.detail;
    if (url) return url;
  }
  return issueInviteLink(db, bot, { accountId, userId, chatId, name, telegramId, eventKey: `self:${userId}:${chatId}` });
}

/** Не чаще раза в `ms` на ключ: 0 — можно, иначе сколько секунд ждать. Память процесса — прод один контейнер. */
export function createCooldown(ms: number) {
  const last = new Map<string, number>();
  return (key: string, now = Date.now()): number => {
    const left = (last.get(key) ?? -ms) + ms - now;
    if (left > 0) return Math.ceil(left / 1000);
    last.set(key, now);
    return 0;
  };
}
