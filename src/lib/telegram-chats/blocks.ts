// Кого убрали из чата: сам человек вернуться не может, пока ему не отправят приглашение снова.
// Запрет принадлежит сотруднику, а не его Telegram-аккаунту.
import type { TelegramBot } from "../integrations/telegram-bot.ts";
import type { ChatRow } from "../integrations/telegram-membership.ts";
import type { LooseDb } from "../supabase/loose.ts";
import { POSTGREST_PAGE_SIZE } from "../supabase/fetch-all.ts";
import { expectedChats, loadMemberships, loadPeople } from "./check.ts";

const TABLE = "telegram_chat_blocks";
const CONFLICT = "account_id,person_id,chat_id";

/** Чат → когда поставлен запрет. */
export async function loadBlockedChats(db: LooseDb, accountId: string, personId: string): Promise<Map<string, string>> {
  const { data, error } = await db
    .from<{ chat_id: string; created_at: string }[]>(TABLE)
    .select("chat_id,created_at")
    .eq("account_id", accountId)
    .eq("person_id", personId);
  if (error) throw new Error(error.message);
  return new Map((data ?? []).map((r) => [r.chat_id, r.created_at]));
}

export const blockKey = (personId: string, chatId: string) => `${personId}\n${chatId}`;

/** Все запреты организации (`blockKey`). У таблицы нет колонки `id`, поэтому не `fetchAllRows`. */
export async function loadAllBlocks(db: LooseDb, accountId: string): Promise<Set<string>> {
  const all = new Set<string>();
  for (let from = 0; ; from += POSTGREST_PAGE_SIZE) {
    const { data, error } = await db
      .from<{ person_id: string; chat_id: string }[]>(TABLE)
      .select("person_id,chat_id")
      .eq("account_id", accountId)
      .order("person_id").order("chat_id")
      .range(from, from + POSTGREST_PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    for (const r of data ?? []) all.add(blockKey(r.person_id, r.chat_id));
    if ((data ?? []).length < POSTGREST_PAGE_SIZE) return all;
  }
}

/**
 * Бан из самого Telegram: запоминаем за сотрудником. Когда его поставили, неизвестно
 * (бывают баны от прежнего увольнения), поэтому время — самое раннее: такой запрет
 * снимает любое приглашение. Уже стоящий запрет не трогаем.
 */
export async function blockBannedChat(db: LooseDb, accountId: string, personId: string, chatId: string): Promise<void> {
  const { error } = await db.from(TABLE).upsert(
    { account_id: accountId, person_id: personId, chat_id: chatId, created_at: new Date(0).toISOString() },
    { onConflict: CONFLICT, ignoreDuplicates: true });
  if (error) throw new Error(error.message);
}

/** Перед уборкой прежнего аккаунта: кто забанен в чате, с новым аккаунтом сам туда не вернётся. */
export async function recordBans(
  db: LooseDb, bot: Pick<TelegramBot, "getChatMember">, accountId: string, personId: string, telegramId: string,
): Promise<void> {
  if (!/^\d{1,15}$/.test(telegramId.trim())) return;
  const chats = await db.from<{ chat_id: string }[]>("telegram_chats").select("chat_id").eq("account_id", accountId);
  if (chats.error) throw new Error(chats.error.message);
  // Разом и порознь: молчание по одному чату не теряет баны в остальных.
  const results = await Promise.allSettled((chats.data ?? []).map(async ({ chat_id }) => {
    const answer = await bot.getChatMember(chat_id, Number(telegramId));
    if (answer.ok && answer.result?.status === "kicked") await blockBannedChat(db, accountId, personId, chat_id);
  }));
  const failed = results.find((r) => r.status === "rejected");
  if (failed) throw failed.reason;
}

/**
 * Запрет на один чат от управляющего. Повторное удаление новее прежних
 * приглашений, поэтому время обновляется. Отвечает этим временем.
 */
export async function blockChat(db: LooseDb, accountId: string, personId: string, chatId: string, at = new Date().toISOString()): Promise<string> {
  const { error } = await db.from(TABLE).upsert({ account_id: accountId, person_id: personId, chat_id: chatId, created_at: at }, { onConflict: CONFLICT });
  if (error) throw new Error(error.message);
  return at;
}

/**
 * Перед «Убрать из чатов»: запрет на чаты этого сотрудника (положенные по
 * должности и те, где его видели). Не ставится, только когда в карточке уже
 * другой Telegram — тогда убирают прежний аккаунт. Отвечает, поставлен ли запрет.
 */
export async function blockRemovedPerson(db: LooseDb, accountId: string, personId: string, removedTelegramId: string): Promise<boolean> {
  const profile = await db.from<{ telegram_id: string | null }>("profiles").select("telegram_id").eq("id", personId).maybeSingle();
  if (profile.error) throw new Error(profile.error.message);
  const current = (profile.data?.telegram_id ?? "").trim();
  if (/^\d{1,15}$/.test(current) && Number(current) !== Number(removedTelegramId.trim())) return false;
  const all = await db
    .from<ChatRow[]>("telegram_chats")
    .select("chat_id,title,invite,role_ids,archived_at")
    .eq("account_id", accountId);
  if (all.error) throw new Error(all.error.message);
  const [[person], rows] = await Promise.all([loadPeople(db, accountId, personId), loadMemberships(db, accountId, personId)]);
  const mine = new Set(rows.filter((r) => r.status === "member").map((r) => r.chat_id));
  // Архивный чат тоже: вернут из архива — запрет должен остаться.
  if (person) for (const c of expectedChats((all.data ?? []).map((c) => ({ ...c, archived_at: null })), person.roleIds)) mine.add(c.chat_id);
  const created_at = new Date().toISOString();
  for (const chat_id of mine) await blockChat(db, accountId, personId, chat_id, created_at);
  return true;
}

/** Приглашение снимает запрет, поставленный не позже него. */
export async function unblockChat(db: LooseDb, accountId: string, personId: string, chatId: string, authorizedAt: string): Promise<void> {
  const { error } = await db.from(TABLE).delete()
    .eq("account_id", accountId).eq("person_id", personId).eq("chat_id", chatId).lte("created_at", authorizedAt);
  if (error) throw new Error(error.message);
}
