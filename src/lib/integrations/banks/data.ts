import "server-only";
import { createClient, getCachedActiveAccountId, getCachedPermissionChecker, getCachedUser } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import { checked } from "@/lib/integrations/settings";
import { bankHealth, type BankHealth } from "./health";
import type { BankAccountOption, BankConnectionView } from "./types";

/**
 * Выписку и ключи видит только владелец. Спрашиваем базу (`is_account_owner`), а не
 * `accounts.owner_id`: на рабочей станции права владельца не действуют.
 */
export async function ownerScope() {
  const [user, accountId, can, client] = await Promise.all([getCachedUser(), getCachedActiveAccountId(), getCachedPermissionChecker(), createClient()]);
  if (!user || !accountId || !can("settings.manage_integrations") || !can("finance.view_bank_accounts")) return null;
  const { data: owner, error } = await client.rpc("is_account_owner", { p_account_id: accountId });
  if (error) throw new Error("Не удалось проверить доступ к банковским подключениям");
  return owner ? { user, accountId, db: asLooseDb(createAdminClient()), client } : null;
}
type Scope = NonNullable<Awaited<ReturnType<typeof ownerScope>>>;

export async function bankOwnerScope(): Promise<Scope> {
  const scope = await ownerScope();
  if (!scope) throw new Error("Банковские подключения доступны владельцу организации");
  return scope;
}

/** Все поля, кроме ключей и захвата: дальше сервера ключи не уходят. */
const VIEW = "id,account_id,bank_account_id,provider,status,sync_from,next_day,secret_expires_on,certificate_expires_on,last_synced_at,completed_at,deep_read_on,bank_balance,balance_at,last_error,error_kind,failing_since,verified_at";

export type BankConnectionItem = BankConnectionView & { health: BankHealth; problemDays: number };

export async function readBankConnections(s: Pick<Scope, "db" | "accountId">): Promise<BankConnectionItem[]> {
  const rows = checked(await s.db.from<BankConnectionView[]>("bank_statement_connections").select(VIEW).eq("account_id", s.accountId).order("created_at")) ?? [];
  const now = new Date();
  return Promise.all(rows.map(async (c) => {
    const r = await s.db.from("bank_statement_days").select("day", { count: "exact", head: true })
      .eq("account_id", s.accountId).eq("connection_id", c.id).gte("day", c.sync_from).not("problem", "is", null);
    if (r.error) throw new Error(r.error.message);
    const problemDays = r.count ?? 0;
    return { ...c, problemDays, health: bankHealth(c, problemDays, now) };
  }));
}

export async function bankPageData(s: Scope) {
  const [accounts, legal, connections] = await Promise.all([
    s.client.from("bank_accounts").select("id,name,account_number,legal_entity_id").eq("account_id", s.accountId).eq("type", "checking").eq("currency", "RUB").eq("is_active", true).is("deleted_at", null).order("name"),
    s.client.from("legal_entities").select("id,name,inn").eq("account_id", s.accountId),
    readBankConnections(s),
  ]);
  if (accounts.error || legal.error) throw new Error("Не удалось получить счета");
  const options: BankAccountOption[] = (accounts.data ?? []).filter((a) => /^\d{20}$/.test(a.account_number ?? "")).map((a) => {
    const entity = legal.data?.find((l) => l.id === a.legal_entity_id);
    return { id: a.id, name: a.name, last4: a.account_number!.slice(-4), legal_name: entity?.name ?? "Юрлицо недоступно", inn: entity?.inn ?? null };
  });
  return { accounts: options, connections, ready: Boolean(process.env.INTEGRATIONS_ENCRYPTION_KEY) };
}

/** Не владелец — null: карточки и пункта на главной у него нет. Сбой чтения — ошибка, а не «всё в порядке». */
export async function readBanksIfOwner(): Promise<BankConnectionItem[] | null> {
  const s = await ownerScope();
  return s ? readBankConnections(s) : null;
}
