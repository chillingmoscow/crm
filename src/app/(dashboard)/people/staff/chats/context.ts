import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import {
  createClient,
  getCachedActiveAccountId,
  getCachedPermissionChecker,
  getCachedUser,
  getCachedWorkstationState,
} from "@/lib/supabase/server";
import type { ChatBoard } from "@/lib/telegram-chats/board";
import { chatStatuses, chatSummary, type ChatStatus, type ChatSummary } from "@/lib/telegram-chats/summary";

export type ChatPersonView = {
  id: string;
  name: string;
  avatarUrl: string | null;
  casual: boolean;
  /** Карточка сотрудника (вкладка «Контакты», там его чаты), если смотрящему она доступна. */
  href: string | null;
  statuses: ChatStatus[];
  summary: ChatSummary;
};

/**
 * Кто смотрит таблицу: `people.edit_staff`, не станция. Организация и заведение —
 * только из сессии. `null` — доступа нет.
 */
export async function chatManagerContext() {
  const [user, can, accountId, station, supabase] = await Promise.all([
    getCachedUser(),
    getCachedPermissionChecker(),
    getCachedActiveAccountId(),
    getCachedWorkstationState(),
    createClient(),
  ]);
  if (!user || !accountId || station.kind !== "none" || !can("people.edit_staff")) return null;
  const { data } = await supabase.rpc("get_active_venue_id");
  const venueId = data as string | null;
  if (!venueId) return null;
  return {
    accountId,
    venueId,
    canOpenCard: can("people.view_staff") && can("people.view_staff_details"),
    db: asLooseDb(createAdminClient()),
  };
}

/** В браузер — без Telegram ID и чужих чатов. */
export function toPeopleView(board: ChatBoard, canOpenCard: boolean): ChatPersonView[] {
  return board.people.map((p) => ({
    id: p.personId,
    name: p.name,
    avatarUrl: p.avatarUrl,
    casual: p.casual,
    href: canOpenCard && !p.casual ? `/people/staff/${p.personId}?tab=contacts` : null,
    statuses: chatStatuses(p, board.chats, board.rows),
    summary: chatSummary(p, board.chats, board.rows),
  }));
}
