// Чтение для управляющего: люди заведения и один сотрудник. База передаётся
// снаружи (service-role); права вызывающего проверяет вызывающий.
import type { ChatRow } from "../integrations/telegram-membership.ts";
import { chunk, fetchAllRows } from "../supabase/fetch-all.ts";
import type { LooseDb, LooseQuery } from "../supabase/loose.ts";
import { loadMemberships, loadPeople, type CheckPerson, type MembershipRow } from "./check.ts";

export type BoardPerson = CheckPerson & { name: string; avatarUrl: string | null; casual: boolean };
export type ChatBoard = {
  /** Бот настроен и есть хотя бы один рабочий чат. */
  ready: boolean;
  people: BoardPerson[];
  chats: ChatRow[];
  rows: MembershipRow[];
};

const NOT_READY: ChatBoard = { ready: false, people: [], chats: [], rows: [] };

async function rowsOf<T>(query: LooseQuery<T[]>): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data ?? [];
}

/** Неархивные чаты организации с настроенным ботом; иначе пусто. */
async function readChats(db: LooseDb, accountId: string): Promise<ChatRow[]> {
  const [settings, chats] = await Promise.all([
    db.from<{ secret: unknown }>("organization_telegram_settings").select("secret").eq("account_id", accountId).maybeSingle(),
    rowsOf(db.from<ChatRow[]>("telegram_chats").select("chat_id,title,invite,role_ids,archived_at").eq("account_id", accountId).is("archived_at", null)),
  ]);
  if (settings.error) throw new Error(settings.error.message);
  return settings.data?.secret ? chats : [];
}

/** Действующие сотрудники и подменные заведения — из тех, кого проверяет фоновая проверка. */
export async function readVenueBoard(db: LooseDb, accountId: string, venueId: string): Promise<ChatBoard> {
  const venue = await rowsOf(db.from<{ id: string }[]>("venues").select("id").eq("id", venueId).eq("account_id", accountId));
  if (!venue.length) return NOT_READY;
  const chats = await readChats(db, accountId);
  if (!chats.length) return NOT_READY;

  const [everyone, rows, members, casual] = await Promise.all([
    loadPeople(db, accountId),
    loadMemberships(db, accountId),
    fetchAllRows(() =>
      db.from<{ user_id: string }[]>("user_venue_roles").select("id,user_id").eq("venue_id", venueId).eq("status", "active").is("fired_at", null),
    ),
    fetchAllRows(() =>
      db.from<{ id: string; name: string }[]>("payroll_employees").select("id,name").eq("account_id", accountId).eq("venue_id", venueId).eq("casual", true).eq("active", true),
    ),
  ]);
  const staffIds = new Set(members.map((m) => m.user_id));
  const casualNames = new Map(casual.map((c) => [c.id, c.name]));
  const here = everyone.filter((p) => staffIds.has(p.personId) || casualNames.has(p.personId));

  type Profile = { id: string; first_name: string | null; last_name: string | null; avatar_url: string | null };
  const profiles = new Map<string, Profile>();
  for (const ids of chunk(here.map((p) => p.personId).filter((id) => staffIds.has(id)), 100)) {
    for (const p of await rowsOf(db.from<Profile[]>("profiles").select("id,first_name,last_name,avatar_url").in("id", ids))) profiles.set(p.id, p);
  }
  const people = here
    .map((p) => {
      const profile = profiles.get(p.personId);
      const full = [profile?.first_name, profile?.last_name].filter(Boolean).join(" ");
      return {
        ...p,
        name: casualNames.get(p.personId) ?? (full || "Сотрудник"),
        avatarUrl: profile?.avatar_url ?? null,
        casual: casualNames.has(p.personId),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, "ru"));
  return { ready: true, people, chats, rows };
}

/** Для карточки сотрудника; `null` — показывать нечего (бота или чатов нет). */
export async function readPersonChats(
  db: LooseDb,
  accountId: string,
  userId: string,
): Promise<{ person: CheckPerson; chats: ChatRow[]; rows: MembershipRow[] } | null> {
  const chats = await readChats(db, accountId);
  if (!chats.length) return null;
  const [[person], rows] = await Promise.all([loadPeople(db, accountId, userId), loadMemberships(db, accountId, userId)]);
  return person ? { person, chats, rows } : null;
}
