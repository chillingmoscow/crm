// «Мои рабочие чаты»: что положено вошедшему, где он состоит и ссылка для вступления.
// База и бот передаются снаружи, поэтому всё проверяется без приложения.
import type { TelegramBot } from "../integrations/telegram-bot.ts";
import { classifyChatMember, type ChatRow, type MemberStatus } from "../integrations/telegram-membership.ts";
import { revokeStaffChatInvites } from "../people/chat-invites-revoke.ts";
import { issueInviteLink } from "../people/invite-link.ts";
import type { LooseDb } from "../supabase/loose.ts";
import { expectedChats, loadMemberships, loadPeople } from "./check.ts";

export type MyChat = {
  chatId: string;
  title: string;
  /** `null` — ещё не проверяли. */
  status: MemberStatus | null;
  /** Последний определённый ответ Telegram. */
  confirmedAt: string | null;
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
        confirmedAt: known.get(c.chat_id)?.confirmedAt ?? null,
      }))
      .sort((a, b) => a.title.localeCompare(b.title, "ru")),
  };
}

/** Сколько чатов осталось: только точно «не состоит». */
export function countToJoin(chats: { status: MemberStatus | null }[]): number {
  return chats.filter((c) => c.status === "absent").length;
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
  const mine = await readMyChats(db, accountId, userId);
  return mine.telegramId ? countToJoin(mine.chats) : 0;
}

export const LINK_FAILED = "Telegram не дал ссылку. Попробуйте ещё раз или сообщите управляющему";
/** Своя ссылка не старше этого открывается повторно; дальше — отзываем и выдаём новую. */
const REUSE_MS = 5 * 60_000;

type LinkBot = Pick<TelegramBot, "unbanChatMember" | "createChatInviteLink" | "revokeChatInviteLink" | "getChatMember">;
/** `member` — человек уже в чате, ссылка не нужна. */
export type LinkResult = { url: string | null; member: boolean };

/**
 * Ссылка в свой чат. `fresh` — не переиспользовать недавнюю. Ссылка одноразовая,
 * поэтому прежние ссылки этого чата отзываются до выдачи новой; отзыв не
 * подтверждён — новую не выдаём. `limit` отвечает, сколько секунд ждать.
 */
export async function myChatLink(
  db: LooseDb,
  bot: LinkBot,
  { accountId, userId, chatId, fresh }: { accountId: string; userId: string; chatId: string; fresh: boolean },
  limit: (userId: string, chatId: string) => number = () => 0,
  now = Date.now(),
): Promise<LinkResult> {
  const { telegramId, name } = await readProfile(db, userId);
  if (!telegramId) throw new Error("Сначала подключите Telegram");
  const expected = await readExpected(db, accountId, userId);
  if (!expected.some((c) => c.chat_id === chatId)) throw new Error("Этого чата нет среди ваших рабочих чатов");
  const rows = await loadMemberships(db, accountId, userId);
  if (rows.some((r) => r.chat_id === chatId && r.status === "member")) return { url: null, member: true };

  const eventKey = `self:${userId}:${chatId}`;
  if (!fresh) {
    const own = await db
      .from<{ detail: string | null; created_at: string }[]>("staff_telegram_actions")
      .select("detail,created_at")
      .eq("account_id", accountId)
      .eq("event_key", eventKey)
      .eq("chat_id", chatId)
      .eq("result", "invited");
    if (own.error) throw new Error(own.error.message);
    const link = own.data?.find((r) => r.detail?.startsWith("https://t.me/") && now - Date.parse(r.created_at) < REUSE_MS);
    if (link) return { url: link.detail, member: false };
  }

  const wait = limit(userId, chatId);
  if (wait) throw new Error(`Ссылку только что выдавали. Повторите через ${wait} с`);

  // Telegram не ответил — не мешаем: ссылка одноразовая.
  const inChat = await bot.getChatMember(chatId, Number(telegramId)).then(classifyChatMember, () => "unknown" as const);
  if (inChat === "member") {
    const saved = await db.rpc("telegram_chat_membership_record", {
      p_account: accountId, p_person: userId, p_chat: chatId, p_status: "member", p_telegram_id: telegramId,
    });
    if (saved.error) console.error("[telegram-chats] record:", saved.error.message);
    return { url: null, member: true };
  }

  if ((await revokeStaffChatInvites(db, bot, accountId, userId, chatId)).kept)
    throw new Error("Не удалось отменить прежнюю ссылку. Попробуйте ещё раз чуть позже");

  let url: string;
  try {
    url = await issueInviteLink(db, bot, { accountId, userId, chatId, name, telegramId, eventKey });
  } catch (error) {
    console.error("[telegram-chats] invite link:", error instanceof Error ? error.message : "unknown");
    throw new Error(LINK_FAILED);
  }

  // Пока выдавали, человека могли уволить или сменить ему Telegram: уборка новую ссылку уже не увидит.
  const [current, still] = await Promise.all([readProfile(db, userId), readExpected(db, accountId, userId)]);
  if (current.telegramId !== telegramId || !still.some((c) => c.chat_id === chatId)) {
    await revokeStaffChatInvites(db, bot, accountId, userId, chatId);
    throw new Error("Пока готовили ссылку, ваши данные изменились. Обновите страницу");
  }
  return { url, member: false };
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

/** Выдача ссылок: пауза на пару «человек — чат» и потолок в час на человека. */
export function createLinkLimit(cooldownMs: number, perHour: number) {
  const pause = createCooldown(cooldownMs);
  const issued = new Map<string, number[]>();
  return (userId: string, chatId: string, now = Date.now()): number => {
    const recent = (issued.get(userId) ?? []).filter((at) => now - at < 3_600_000);
    if (recent.length >= perHour) return Math.ceil((recent[0] + 3_600_000 - now) / 1000);
    const wait = pause.take(`${userId}:${chatId}`, now);
    if (!wait) issued.set(userId, [...recent, now]);
    return wait;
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
