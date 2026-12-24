// Кого управляющий убрал из чата: сам человек вернуться не может, пока ему не отправят приглашение снова.
import type { LooseDb } from "../supabase/loose.ts";

const TABLE = "telegram_chat_blocks";

export async function loadBlockedChats(db: LooseDb, accountId: string, personId: string): Promise<Set<string>> {
  const { data, error } = await db.from<{ chat_id: string }[]>(TABLE).select("chat_id").eq("account_id", accountId).eq("person_id", personId);
  if (error) throw new Error(error.message);
  return new Set((data ?? []).map((r) => r.chat_id));
}

/**
 * Перед «Убрать из чатов»: запрет на все чаты организации — только когда убирают
 * нынешний Telegram сотрудника. Уборка прежнего аккаунта никого не запирает.
 */
export async function blockRemovedPerson(db: LooseDb, accountId: string, personId: string, removedTelegramId: string): Promise<void> {
  const profile = await db.from<{ telegram_id: string | null }>("profiles").select("telegram_id").eq("id", personId).maybeSingle();
  if (profile.error) throw new Error(profile.error.message);
  if ((profile.data?.telegram_id ?? "").trim() !== removedTelegramId.trim()) return;
  const chats = await db.from<{ chat_id: string }[]>("telegram_chats").select("chat_id").eq("account_id", accountId).is("archived_at", null);
  if (chats.error) throw new Error(chats.error.message);
  for (const { chat_id } of chats.data ?? []) {
    const saved = await db.from(TABLE).upsert(
      { account_id: accountId, person_id: personId, chat_id },
      { onConflict: "account_id,person_id,chat_id" });
    if (saved.error) throw new Error(saved.error.message);
  }
}

/** Приглашение от управляющего или при найме снимает запрет. */
export async function unblockChat(db: LooseDb, accountId: string, personId: string, chatId: string): Promise<void> {
  const { error } = await db.from(TABLE).delete().eq("account_id", accountId).eq("person_id", personId).eq("chat_id", chatId);
  if (error) throw new Error(error.message);
}
