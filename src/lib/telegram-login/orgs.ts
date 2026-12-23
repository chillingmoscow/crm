import type { LooseDb } from "../supabase/loose.ts";
import type { TelegramOrg } from "./gate.ts";

export type TelegramOrgs = {
  /** Все организации человека: свои и те, где он действующий сотрудник. */
  accountIds: string[];
  /** Из них — с сохранёнными настройками Telegram. */
  orgs: TelegramOrg[];
};

/**
 * Организации человека и их настройки входа — одно чтение и для заслона, и для
 * кнопки. Состав тот же, что в триггере `private.profiles_telegram_id_guard`
 * (536): владелец входит и без должности. Сбой — исключение.
 */
export async function readTelegramOrgs(db: LooseDb, userId: string): Promise<TelegramOrgs> {
  const [owned, member] = await Promise.all([
    db.from<{ id: string }[]>("accounts").select("id").eq("owner_id", userId),
    db
      .from<{ venues: { account_id: string } }[]>("user_venue_roles")
      .select("venues!inner(account_id)")
      .eq("user_id", userId)
      .eq("status", "active")
      .is("venues.archived_at", null),
  ]);
  const failed = owned.error ?? member.error;
  if (failed) throw new Error(failed.message);
  const ownedIds = new Set((owned.data ?? []).map((a) => a.id));
  const accountIds = [...new Set([...ownedIds, ...(member.data ?? []).map((m) => m.venues.account_id)])];
  if (!accountIds.length) return { accountIds, orgs: [] };
  const settings = await db
    .from<{ account_id: string; secret: unknown; login_client_id: string | null; require_telegram: boolean }[]>(
      "organization_telegram_settings",
    )
    .select("account_id,secret,login_client_id,require_telegram")
    .in("account_id", accountIds)
    .order("account_id");
  if (settings.error) throw new Error(settings.error.message);
  return {
    accountIds,
    orgs: (settings.data ?? []).map((s) => ({
      accountId: s.account_id,
      owned: ownedIds.has(s.account_id),
      requireTelegram: s.require_telegram,
      loginClientId: s.login_client_id,
      hasBot: !!s.secret,
    })),
  };
}
