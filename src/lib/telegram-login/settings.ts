import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb, type LooseDb } from "@/lib/supabase/loose";
import { telegramFieldNote } from "./link";

export type TelegramLogin = {
  /** Организация, чьим ботом входим. */
  accountId: string;
  clientId: string;
  /** Все организации человека: своя и те, где он действующий сотрудник. */
  accountIds: string[];
};

/**
 * Настроен ли вход через Telegram для человека. Условие то же, что в триггере
 * `private.profiles_telegram_id_guard` (536): хватает одной из его организаций.
 * Настроен в нескольких — берём активную (`preferAccountId`).
 */
export async function findTelegramLogin(
  db: LooseDb,
  userId: string,
  preferAccountId: string | null = null,
): Promise<TelegramLogin | null> {
  const [owned, member] = await Promise.all([
    db.from<{ id: string }[]>("accounts").select("id").eq("owner_id", userId),
    db
      .from<{ venues: { account_id: string } }[]>("user_venue_roles")
      .select("venues!inner(account_id)")
      .eq("user_id", userId)
      .eq("status", "active")
      .is("venues.archived_at", null),
  ]);
  if (owned.error ?? member.error) throw new Error((owned.error ?? member.error)!.message);
  const accountIds = [
    ...new Set([...(owned.data ?? []).map((a) => a.id), ...(member.data ?? []).map((m) => m.venues.account_id)]),
  ];
  if (!accountIds.length) return null;
  const settings = await db
    .from<{ account_id: string; login_client_id: string | null }[]>("organization_telegram_settings")
    .select("account_id,login_client_id")
    .in("account_id", accountIds)
    .order("account_id");
  if (settings.error) throw new Error(settings.error.message);
  const ready = (settings.data ?? []).filter((s) => s.login_client_id?.trim());
  const row = ready.find((s) => s.account_id === preferAccountId) ?? ready[0];
  return row ? { accountId: row.account_id, clientId: row.login_client_id!.trim(), accountIds } : null;
}

/** Для экранов: сбой чтения не закрывает страницу — вход считается ненастроенным. */
export async function loadTelegramLogin(
  userId: string,
  preferAccountId: string | null = null,
): Promise<TelegramLogin | null> {
  try {
    return await findTelegramLogin(asLooseDb(createAdminClient()), userId, preferAccountId);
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
