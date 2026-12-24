import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { readVenueBoard } from "@/lib/telegram-chats/board";
import { StaffChatsClient } from "./_components/chats-client";
import { chatManagerContext, toPeopleView } from "./context";

export const metadata: Metadata = { title: "Чаты сотрудников" };

export default async function StaffChatsPage() {
  const context = await chatManagerContext();
  if (!context) redirect("/dashboard");
  const supabase = await createClient();
  const [board, { data: venue }] = await Promise.all([
    readVenueBoard(context.db, context.accountId, context.venueId),
    supabase.from("venues").select("timezone").eq("id", context.venueId).maybeSingle(),
  ]);
  return (
    <StaffChatsClient
      // Другое заведение — другой экран, а не прежнее состояние.
      key={context.venueId}
      initial={{ ready: board.ready, people: toPeopleView(board, context.canOpenCard) }}
      timezone={venue?.timezone || "Europe/Moscow"}
    />
  );
}
