import "server-only";
import { readImpersonationStatus } from "@/lib/impersonation/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb, type LooseDb } from "@/lib/supabase/loose";
import { getCachedActiveAccountId, getCachedWorkstationState } from "@/lib/supabase/server";
import { needsTelegram, telegramConfigured, type TelegramOrg } from "./gate";
import { findTelegramLogin } from "./settings";

export type TelegramGate = {
  /** Client ID для кнопки: приложение закрыто до подключения. `null` — заслона нет. */
  clientId: string | null;
  /** Станция: у вошедшего нет Telegram, а подключить его можно — напомнить. */
  remindOnStation: boolean;
};

const OPEN: TelegramGate = { clientId: null, remindOnStation: false };

/**
 * Нужен ли вошедшему экран «Подключите Telegram». Один ответ и для layout, и для
 * самого экрана — иначе они гоняли бы человека друг к другу. Любой сбой чтения
 * или сомнение (станция? просмотр за другого?) — заслона нет.
 */
export async function loadTelegramGate(userId: string): Promise<TelegramGate> {
  try {
    const db = asLooseDb(createAdminClient());
    const profile = await db
      .from<{ telegram_id: string | null }>("profiles")
      .select("telegram_id")
      .eq("id", userId)
      .maybeSingle();
    if (profile.error) throw new Error(profile.error.message);
    // У большинства ID есть: дальше ничего не читаем.
    if (!profile.data || profile.data.telegram_id?.trim()) return OPEN;

    const [orgs, station, impersonation] = await Promise.all([
      readOrgs(db, userId),
      getCachedWorkstationState(),
      readImpersonationStatus(userId),
    ]);
    if (station.kind === "station") return { clientId: null, remindOnStation: orgs.some(telegramConfigured) };
    const needs = needsTelegram({
      telegramId: null,
      orgs,
      station: station.kind !== "none",
      impersonating: impersonation !== "none",
    });
    if (!needs) return OPEN;
    // Тот же вход, который примет сервер (`connectTelegram`); не нашёлся — не запираем.
    const login = await findTelegramLogin(db, userId, await getCachedActiveAccountId());
    return { clientId: login?.clientId ?? null, remindOnStation: false };
  } catch (error) {
    console.error("[telegram-login] gate:", error);
    return OPEN;
  }
}

/** Организации, где у человека действующая роль. */
async function readOrgs(db: LooseDb, userId: string): Promise<TelegramOrg[]> {
  const member = await db
    .from<{ venues: { account_id: string } }[]>("user_venue_roles")
    .select("venues!inner(account_id)")
    .eq("user_id", userId)
    .eq("status", "active")
    .is("venues.archived_at", null);
  if (member.error) throw new Error(member.error.message);
  const accountIds = [...new Set((member.data ?? []).map((m) => m.venues.account_id))];
  if (!accountIds.length) return [];
  const settings = await db
    .from<{ secret: unknown; login_client_id: string | null; require_telegram: boolean }[]>("organization_telegram_settings")
    .select("secret,login_client_id,require_telegram")
    .in("account_id", accountIds);
  if (settings.error) throw new Error(settings.error.message);
  return (settings.data ?? []).map((s) => ({
    requireTelegram: s.require_telegram,
    loginClientId: s.login_client_id,
    hasBot: !!s.secret,
  }));
}
