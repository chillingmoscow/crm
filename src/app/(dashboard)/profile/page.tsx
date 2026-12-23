import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient, getCachedActiveAccountId } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadTelegramLogin } from "@/lib/telegram-login/settings";
import { ProfileSettingsPage } from "./_components/profile-settings-page";
import type { OwnProfile } from "./actions";

export const metadata: Metadata = { title: "Профиль" };

// force-dynamic: эта страница per-user (читает auth-cookie) и должна
// всегда показывать свежие данные после save. См. комментарий в
// /people/staff/[userId]/page.tsx — та же причина.
export const dynamic = "force-dynamic";

export default async function ProfilePage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  // Телефон, Telegram, дату рождения и адрес из profiles пользовательский
  // клиент не читает (миграция 360) — свой профиль берём admin-клиентом
  // по id из проверенной сессии.
  const [{ data: profile }, telegramLogin] = await Promise.all([
    createAdminClient()
      .from("profiles")
      .select(
        "id, first_name, last_name, phone, telegram_id, gender, birth_date, birth_date_set_at, address, avatar_url",
      )
      .eq("id", user.id)
      .returns<OwnProfile[]>()
      .maybeSingle(),
    getCachedActiveAccountId().then((accountId) => loadTelegramLogin(user.id, accountId)),
  ]);

  if (!profile) redirect("/onboarding");

  return (
    <ProfileSettingsPage
      profile={profile}
      email={user.email ?? ""}
      emailConfirmed={Boolean(user.email_confirmed_at)}
      telegramClientId={telegramLogin?.clientId ?? null}
    />
  );
}
