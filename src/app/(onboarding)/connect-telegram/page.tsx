import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCachedUser } from "@/lib/supabase/server";
import { loadTelegramGate } from "@/lib/telegram-login/gate-state";
import { ConnectTelegramScreen } from "./_components/connect-telegram-screen";

export const metadata: Metadata = { title: "Подключите Telegram" };

/**
 * Заслон: сюда dashboard-layout отправляет вошедшего без Telegram, когда
 * организация его требует. Отдельный адрес, а не экран поверх любой страницы:
 * вход Telegram работает только на адресах из `TELEGRAM_LOGIN_PATHS`.
 */
export default async function ConnectTelegramPage() {
  const user = await getCachedUser();
  if (!user) redirect("/login");
  const { clientId } = await loadTelegramGate(user.id);
  if (!clientId) redirect("/dashboard");
  return <ConnectTelegramScreen clientId={clientId} email={user.email ?? null} />;
}
