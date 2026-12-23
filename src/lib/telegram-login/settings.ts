import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb, type LooseDb } from "@/lib/supabase/loose";
import { getCachedActiveAccountId } from "@/lib/supabase/server";
import { chooseTelegramLogin } from "./gate";
import { telegramFieldNote } from "./link";
import { readTelegramOrgs } from "./orgs";

export type TelegramLogin = {
  /** Организация, чьим ботом входим. */
  accountId: string;
  clientId: string;
  /** Все организации человека: своя и те, где он действующий сотрудник. */
  accountIds: string[];
};

/**
 * Каким ботом человек подключает Telegram; `null` — вход не настроен ни в одной
 * из его организаций. Выбор — `chooseTelegramLogin`.
 */
export async function findTelegramLogin(
  db: LooseDb,
  userId: string,
  activeAccountId: string | null,
  trial = false,
): Promise<TelegramLogin | null> {
  const { accountIds, orgs } = await readTelegramOrgs(db, userId);
  const login = chooseTelegramLogin(orgs, activeAccountId, trial);
  return login ? { ...login, accountIds } : null;
}

/** Для экранов: сбой чтения не закрывает страницу — вход считается ненастроенным. */
export async function loadTelegramLogin(userId: string): Promise<TelegramLogin | null> {
  try {
    return await findTelegramLogin(asLooseDb(createAdminClient()), userId, await getCachedActiveAccountId());
  } catch (error) {
    console.error("[telegram-login] settings:", error);
    return null;
  }
}

/**
 * Форма прислала свой Telegram ID. Вход настроен — писать его нельзя (база
 * отклонила бы всю строку, 536): `byButton`, а `note` говорит человеку, что
 * введённое не сохранено.
 */
export async function checkTypedTelegram(
  userId: string,
  typed: string | null,
): Promise<{ byButton: boolean; note: string | null }> {
  if (!(await loadTelegramLogin(userId))) return { byButton: false, note: null };
  const stored = await asLooseDb(createAdminClient())
    .from<{ telegram_id: string | null }>("profiles")
    .select("telegram_id")
    .eq("id", userId)
    .maybeSingle();
  if (stored.error) console.error("[telegram-login] stored id:", stored.error.message);
  return { byButton: true, note: telegramFieldNote(typed, stored.data?.telegram_id ?? null) };
}
