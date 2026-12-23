import "server-only";
import { readImpersonationStatus } from "@/lib/impersonation/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import { getCachedActiveAccountId, getCachedWorkstationState } from "@/lib/supabase/server";
import { chooseTelegramLogin, needsTelegram, telegramConfigured } from "./gate";
import { readTelegramOrgs } from "./orgs";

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

    const [{ orgs }, station, impersonation, activeAccountId] = await Promise.all([
      readTelegramOrgs(db, userId),
      getCachedWorkstationState(),
      readImpersonationStatus(userId),
      getCachedActiveAccountId(),
    ]);
    if (station.kind === "station") return { clientId: null, remindOnStation: orgs.some(telegramConfigured) };
    const needs = needsTelegram({
      telegramId: null,
      orgs,
      station: station.kind !== "none",
      impersonating: impersonation !== "none",
    });
    return needs ? { clientId: chooseTelegramLogin(orgs, activeAccountId)?.clientId ?? null, remindOnStation: false } : OPEN;
  } catch (error) {
    console.error("[telegram-login] gate:", error);
    return OPEN;
  }
}

/** Client ID для пробного входа (`?trial=1`): владельцу активной организации с настроенным входом, иначе `null`. */
export async function loadTelegramTrial(userId: string): Promise<string | null> {
  try {
    const [{ orgs }, station, impersonation, activeAccountId] = await Promise.all([
      readTelegramOrgs(asLooseDb(createAdminClient()), userId),
      getCachedWorkstationState(),
      readImpersonationStatus(userId),
      getCachedActiveAccountId(),
    ]);
    if (station.kind !== "none" || impersonation !== "none") return null;
    return chooseTelegramLogin(orgs.filter((org) => org.owned), activeAccountId, true)?.clientId ?? null;
  } catch (error) {
    console.error("[telegram-login] trial:", error);
    return null;
  }
}
