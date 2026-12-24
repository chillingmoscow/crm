// Что управляющий скрыл в «Чатах»: отдельный чат человека или человек целиком.
// Из чатов никого не удаляет, на проверку не влияет.
import type { LooseDb } from "../supabase/loose.ts";
import { POSTGREST_PAGE_SIZE } from "../supabase/fetch-all.ts";
import { blockKey } from "./blocks.ts";

const TABLE = "telegram_chat_ignores";
/** Вместо ID чата: за человеком не следим совсем. */
export const WHOLE_PERSON = "*";

/** Скрытое в организации (или у одного человека), ключи — `blockKey`. У таблицы нет `id`, поэтому не `fetchAllRows`. */
export async function loadIgnores(db: LooseDb, accountId: string, personId?: string): Promise<Set<string>> {
  const all = new Set<string>();
  for (let from = 0; ; from += POSTGREST_PAGE_SIZE) {
    let q = db.from<{ person_id: string; chat_id: string }[]>(TABLE).select("person_id,chat_id").eq("account_id", accountId);
    if (personId) q = q.eq("person_id", personId);
    const { data, error } = await q.order("person_id").order("chat_id").range(from, from + POSTGREST_PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    for (const r of data ?? []) all.add(blockKey(r.person_id, r.chat_id));
    if ((data ?? []).length < POSTGREST_PAGE_SIZE) return all;
  }
}

export function isIgnored(hidden: ReadonlySet<string>, personId: string, chatId: string): boolean {
  return hidden.has(blockKey(personId, WHOLE_PERSON)) || hidden.has(blockKey(personId, chatId));
}

/** Скрыть или вернуть. `false` — так уже и было (в журнал писать нечего). */
export async function setIgnored(
  db: LooseDb,
  { accountId, personId, chatId, by }: { accountId: string; personId: string; chatId: string; by: string },
  hidden: boolean,
): Promise<boolean> {
  const table = db.from<{ chat_id: string }[]>(TABLE);
  const { data, error } = await (hidden
    ? table.upsert(
        { account_id: accountId, person_id: personId, chat_id: chatId, created_by: by },
        { onConflict: "account_id,person_id,chat_id", ignoreDuplicates: true },
      )
    : table.delete().eq("account_id", accountId).eq("person_id", personId).eq("chat_id", chatId)
  ).select("chat_id");
  if (error) throw new Error(error.message);
  return !!data?.length;
}
