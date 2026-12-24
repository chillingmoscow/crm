import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCachedUser } from "@/lib/supabase/server";
import { loadMyChats } from "@/lib/telegram-chats/mine";
import { MyChatsScreen } from "./_components/my-chats-screen";

export const metadata: Metadata = { title: "Рабочие чаты" };
export const dynamic = "force-dynamic";

export default async function MyChatsPage() {
  const user = await getCachedUser();
  if (!user) redirect("/login");
  return <MyChatsScreen initial={await loadMyChats()} />;
}
