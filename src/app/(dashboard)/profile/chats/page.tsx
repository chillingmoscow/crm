import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCachedUser } from "@/lib/supabase/server";
import { loadMyChats } from "@/lib/telegram-chats/mine";
import { loadTelegramLogin } from "@/lib/telegram-login/settings";
import { MyChatsScreen } from "./_components/my-chats-screen";

export const metadata: Metadata = { title: "Рабочие чаты" };
export const dynamic = "force-dynamic";

export default async function MyChatsPage() {
  const user = await getCachedUser();
  if (!user) redirect("/login");
  const [view, login] = await Promise.all([loadMyChats(), loadTelegramLogin(user.id)]);
  return <MyChatsScreen initial={view} telegramClientId={login?.clientId ?? null} />;
}
