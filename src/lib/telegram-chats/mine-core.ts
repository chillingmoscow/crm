// «Мои рабочие чаты»: что положено вошедшему, где он состоит и ссылка для вступления.
// База и бот передаются снаружи, поэтому всё проверяется без приложения.
import type { TelegramBot } from "../integrations/telegram-bot.ts";
import { classifyChatMember, type ChatRow, type MemberStatus } from "../integrations/telegram-membership.ts";
import { revokeStaffChatInvites } from "../people/chat-invites-revoke.ts";
import { issueInviteLink } from "../people/invite-link.ts";
import type { LooseDb } from "../supabase/loose.ts";
import { blockBannedChat, loadBlockedChats } from "./blocks.ts";
import { checkableTelegramId, expectedChats, loadMemberships, loadPeople } from "./check.ts";
import { isIgnored, loadIgnores } from "./ignores.ts";
import { isMissing } from "./summary.ts";

export type MyChat = {
  chatId: string;
  title: string;
  /** `null` — ещё не проверяли. */
  status: MemberStatus | null;
  /** Последний определённый ответ Telegram. */
  confirmedAt: string | null;
  /** Убрал управляющий: вернуться можно только по его приглашению. */
  removed: boolean;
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
  return {
    telegramId: checkableTelegramId(data?.telegram_id ?? null),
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
  const [{ telegramId }, expected, rows, blocked] = await Promise.all([
    readProfile(db, userId),
    readExpected(db, accountId, userId),
    loadMemberships(db, accountId, userId),
    loadBlockedChats(db, accountId, userId),
  ]);
  const known = new Map(rows.map((r) => [r.chat_id, r]));
  return {
    telegramId,
    chats: expected
      .map((c) => ({
        chatId: c.chat_id,
        title: c.title || c.chat_id,
        status: known.get(c.chat_id)?.status ?? null,
        confirmedAt: known.get(c.chat_id)?.confirmedAt ?? null,
        removed: blocked.has(c.chat_id),
      }))
      .sort((a, b) => a.title.localeCompare(b.title, "ru")),
  };
}

/** Сколько чатов осталось: только точно «не состоит», без скрытого управляющим. */
export function countToJoin(chats: { status: MemberStatus | null; removed?: boolean; hidden?: boolean }[]): number {
  return chats.filter((c) => isMissing({ state: c.status, removed: !!c.removed, hidden: !!c.hidden })).length;
}

/** Сколько чатов осталось — для главной: пока ни одной строки «не состоит», остальное не читаем. */
export async function countAbsentExpected(db: LooseDb, accountId: string, userId: string): Promise<number> {
  const absent = await db
    .from<{ chat_id: string }[]>("telegram_chat_memberships")
    .select("chat_id")
    .eq("account_id", accountId)
    .eq("person_id", userId)
    .eq("status", "absent");
  if (absent.error) throw new Error(absent.error.message);
  if (!absent.data?.length) return 0;
  const [mine, ignores] = await Promise.all([readMyChats(db, accountId, userId), loadIgnores(db, accountId, userId)]);
  return mine.telegramId ? countToJoin(mine.chats.map((c) => ({ ...c, hidden: isIgnored(ignores, userId, c.chatId) }))) : 0;
}

export const REMOVED = "Вас убрали из этого чата. Вернуться можно по приглашению управляющего";
export const LINK_FAILED = "Telegram не дал ссылку. Попробуйте ещё раз или сообщите управляющему";
/** Своя ссылка не старше этого открывается повторно; дальше — отзываем и выдаём новую. */
const REUSE_MS = 5 * 60_000;

type LinkBot = Pick<TelegramBot, "unbanChatMember" | "createChatInviteLink" | "revokeChatInviteLink" | "getChatMember">;
/** `member` — человек уже в чате, ссылка не нужна. */
export type LinkResult = { url: string | null; member: boolean };

/**
 * Ссылка в свой чат. `fresh` — не переиспользовать недавнюю. Ссылка одноразовая,
 * поэтому прежние ссылки этого чата отзываются до выдачи новой; Telegram не
 * ответил — новую не выдаём, отказал насовсем (сменили бота) — выдаём, а прежняя
 * остаётся в журнале. `limit.take` отвечает, сколько секунд ждать; ссылку не
 * получили — попытка возвращается.
 */
export async function myChatLink(
  db: LooseDb,
  bot: LinkBot,
  { accountId, userId, chatId, fresh }: { accountId: string; userId: string; chatId: string; fresh: boolean },
  limit: LinkLimit = NO_LIMIT,
  now = Date.now(),
): Promise<LinkResult> {
  const { telegramId, name } = await readProfile(db, userId);
  if (!telegramId) throw new Error("Сначала подключите Telegram");
  const expected = await readExpected(db, accountId, userId);
  if (!expected.some((c) => c.chat_id === chatId)) throw new Error("Этого чата нет среди ваших рабочих чатов");
  const rows = await loadMemberships(db, accountId, userId);
  if (rows.some((r) => r.chat_id === chatId && r.status === "member")) return { url: null, member: true };
  if ((await loadBlockedChats(db, accountId, userId)).has(chatId)) throw new Error(REMOVED);

  if (!fresh) {
    const own = await db
      .from<{ event_key: string; detail: string | null; created_at: string }[]>("staff_telegram_actions")
      .select("event_key,detail,created_at")
      .eq("account_id", accountId)
      .eq("user_id", userId)
      .eq("chat_id", chatId)
      .eq("result", "invited");
    if (own.error) throw new Error(own.error.message);
    const link = (own.data ?? [])
      .filter((r) => r.event_key.startsWith("self:") && r.detail?.startsWith("https://t.me/") && now - Date.parse(r.created_at) < REUSE_MS)
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
    if (link) return { url: link.detail, member: false };
  }

  const wait = limit.take(userId, chatId);
  if (wait) throw new Error(`Ссылку только что выдавали. Повторите через ${wait} с`);
  let given = false;
  try {
    // Telegram не ответил — не мешаем: ссылка одноразовая.
    const answer = await bot.getChatMember(chatId, Number(telegramId)).catch(() => null);
    // Бан поставил админ прямо в Telegram: сами его не снимаем.
    if (answer?.ok && answer.result?.status === "kicked") {
      // Запоминаем за сотрудником: с другим Telegram он тоже сам не вернётся.
      await blockBannedChat(db, accountId, userId, chatId);
      throw new Error(REMOVED);
    }
    const inChat = answer ? classifyChatMember(answer) : "unknown";
    if (inChat === "member") {
      const saved = await db.rpc("telegram_chat_membership_record", {
        p_account: accountId, p_person: userId, p_chat: chatId, p_status: "member", p_telegram_id: telegramId,
      });
      if (saved.error) console.error("[telegram-chats] record:", saved.error.message);
      return { url: null, member: true };
    }

    if ((await revokeStaffChatInvites(db, bot, accountId, userId, chatId)).unconfirmed)
      throw new Error("Не удалось отменить прежнюю ссылку. Попробуйте ещё раз чуть позже");

    let url: string;
    try {
      // Ключ на каждую выдачу свой: прежняя неотозванная ссылка не должна затираться.
      url = await issueInviteLink(db, bot, { accountId, userId, chatId, name, telegramId, eventKey: `self:${userId}:${chatId}:${now}`, unban: false });
    } catch (error) {
      console.error("[telegram-chats] invite link:", error instanceof Error ? error.message : "unknown");
      throw new Error(LINK_FAILED);
    }

    // Пока выдавали, человека могли убрать, уволить или сменить ему Telegram: уборка новую ссылку уже не увидит.
    const [current, still, blocked] = await Promise.all([
      readProfile(db, userId), readExpected(db, accountId, userId), loadBlockedChats(db, accountId, userId),
    ]);
    if (current.telegramId !== telegramId || !still.some((c) => c.chat_id === chatId) || blocked.has(chatId)) {
      await revokeStaffChatInvites(db, bot, accountId, userId, chatId);
      throw new Error("Пока готовили ссылку, ваши данные изменились. Обновите страницу");
    }
    given = true;
    return { url, member: false };
  } finally {
    if (!given) limit.release(userId, chatId);
  }
}

/** Что сказать после «Проверить»: по каким чатам Telegram не дал определённого ответа. */
export function recheckNote(before: MyChat[], after: MyChat[]): string | null {
  const was = new Map(before.map((c) => [c.chatId, c.confirmedAt]));
  const missed = after.filter((c) => !c.confirmedAt || c.confirmedAt === was.get(c.chatId)).map((c) => c.title);
  return missed.length ? `Не удалось проверить: ${missed.join(", ")}. Нажмите ещё раз через полминуты` : null;
}

/** Порядок проверки: сначала где человека нет или неизвестно, потом где он есть. */
export function recheckOrder(chats: MyChat[]): string[] {
  return [...chats].sort((a, b) => Number(a.status === "member") - Number(b.status === "member")).map((c) => c.chatId);
}

/** Не чаще раза в `ms` на ключ: `take` — 0 (можно) или сколько секунд ждать. Память процесса — прод один контейнер. */
export function createCooldown(ms: number) {
  const last = new Map<string, number>();
  return {
    take(key: string, now = Date.now()): number {
      const left = (last.get(key) ?? -ms) + ms - now;
      if (left > 0) return Math.ceil(left / 1000);
      last.set(key, now);
      return 0;
    },
    release: (key: string) => void last.delete(key),
  };
}

export type LinkLimit = {
  take: (userId: string, chatId: string, now?: number) => number;
  release: (userId: string, chatId: string) => void;
};
const NO_LIMIT: LinkLimit = { take: () => 0, release: () => undefined };

/** Выдача ссылок: пауза на пару «человек — чат» и потолок в час на человека. */
export function createLinkLimit(cooldownMs: number, perHour: number): LinkLimit {
  const pause = createCooldown(cooldownMs);
  const issued = new Map<string, { chatId: string; at: number }[]>();
  return {
    take(userId, chatId, now = Date.now()) {
      const recent = (issued.get(userId) ?? []).filter((i) => now - i.at < 3_600_000);
      if (recent.length >= perHour) return Math.ceil((recent[0].at + 3_600_000 - now) / 1000);
      const wait = pause.take(`${userId}:${chatId}`, now);
      if (!wait) issued.set(userId, [...recent, { chatId, at: now }]);
      return wait;
    },
    release(userId, chatId) {
      pause.release(`${userId}:${chatId}`);
      const list = issued.get(userId) ?? [];
      const last = list.map((x) => x.chatId).lastIndexOf(chatId);
      if (last >= 0) issued.set(userId, list.filter((_, i) => i !== last));
    },
  };
}

/** Задачи с одним ключом идут по очереди: вторая увидит то, что сделала первая. */
export function createQueue() {
  const tails = new Map<string, Promise<unknown>>();
  return <T>(key: string, task: () => Promise<T>): Promise<T> => {
    const run = (tails.get(key) ?? Promise.resolve()).then(task);
    const tail = run.catch(() => undefined).then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
    tails.set(key, tail);
    return run;
  };
}
