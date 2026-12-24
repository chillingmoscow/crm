// Проверка участия в рабочих чатах: кого и когда спрашивать и что записать.
// База и бот передаются снаружи, поэтому всё проверяется без приложения.
import type { TelegramBot } from "../integrations/telegram-bot.ts";
import { blockBannedChat } from "./blocks.ts";
import { chatsForRole, classifyChatMember, type ChatRow, type MemberStatus } from "../integrations/telegram-membership.ts";
import { chunk, fetchAllRows, POSTGREST_PAGE_SIZE } from "../supabase/fetch-all.ts";
import type { LooseDb, LooseQuery } from "../supabase/loose.ts";

/** Кого проверяем: `personId` — учётная запись сотрудника или запись подменного в зарплате. */
export type CheckPerson = { personId: string; telegramId: string | null; roleIds: string[] };
/** Строка `telegram_chat_memberships`: `checked_at` — последняя попытка, `confirmedAt` — последний определённый ответ. */
export type MembershipRow = { person_id: string; chat_id: string; status: MemberStatus; checked_at: string; confirmedAt: string | null };
export type DueCheck = { personId: string; telegramId: string; chatId: string };
export type CheckOptions = {
  /** Время (мс), после которого новые запросы в Telegram не начинаются. */
  deadline: number;
  accountId?: string;
  personId?: string;
  /** Только эти люди — «Проверить сейчас» по выбранному заведению. */
  personIds?: string[];
  /** Не смотреть на давность — «Проверить сейчас», всегда вместе с `accountId`. */
  force?: boolean;
  /** Сначала положенные пары, потом остальные (только вместе с `accountId`). */
  expectedFirst?: boolean;
  /**
   * Что спрашивали не дольше этого назад: «состоит» не брать вовсе, остальное —
   * после всех, на свободные места (человек мог только что вступить).
   */
  skipAttemptedMs?: number;
  /** Только эти чаты, в этом порядке. */
  chatIds?: string[];
};

/** Сколько пар «человек — чат» проверяется за один проход. */
export const CHECKS_PER_RUN = 30;
/** «Проверить сейчас» у управляющего: спрошенное за это время считается свежим. */
export const RECHECK_FRESH_MS = 10 * 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

type ChatMemberResponse = Parameters<typeof classifyChatMember>[0];

/**
 * Ответ getChatMember. «member not found» доказывает отсутствие, только когда
 * бот сам администратор чата; всё недоказанное — «не проверить».
 */
export function classifyForCheck(res: ChatMemberResponse, botSeesChat: boolean): MemberStatus {
  if (!res.ok && /member not found/i.test(res.description ?? "")) return botSeesChat ? "absent" : "unknown";
  return classifyChatMember(res);
}

/** Неудачная проверка не отменяет определённый ответ. То же правило — в `telegram_chat_membership_record` (542). */
export function mergeStatus(prev: MemberStatus | null, next: MemberStatus): MemberStatus {
  return next === "unknown" ? (prev ?? "unknown") : next;
}

/** Чаты, положенные человеку: объединение по всем его должностям. Одно правило для проверки и для самого сотрудника. */
export function expectedChats(chats: ChatRow[], roleIds: string[]): ChatRow[] {
  const byId = new Map((roleIds.length ? roleIds : [null]).flatMap((role) => chatsForRole(chats, role).map((c) => [c.chat_id, c] as const)));
  return [...byId.values()];
}

/**
 * Числовой Telegram ID, по которому можно проверить участие; иначе `null`.
 * Пробелы по краям режет и база (`private.telegram_id_trim`, 542) — тот же набор, что `trim()`.
 */
export function checkableTelegramId(value: string | null): string | null {
  const id = value?.trim() ?? "";
  return /^\d{1,15}$/.test(id) ? id : null;
}

const rowKey = (personId: string, chatId: string) => `${personId}\n${chatId}`;
const checkedAt = (row: MembershipRow | undefined) => (row ? Date.parse(row.checked_at) : 0);

/**
 * Кого пора проверить, самые давние первыми (ни разу не проверенные — раньше
 * всех). Положенный чат без участия — раз в час, остальное — раз в сутки.
 */
export function dueChecks(
  people: CheckPerson[],
  chats: ChatRow[],
  rows: MembershipRow[],
  now: number,
  limit: number,
  force = false,
  { expectedFirst = false, skipAttemptedMs = 0 }: Pick<CheckOptions, "expectedFirst" | "skipAttemptedMs"> = {},
): DueCheck[] {
  const known = new Map(rows.map((r) => [rowKey(r.person_id, r.chat_id), r]));
  const live = chats.filter((c) => !c.archived_at);
  const due: (DueCheck & { at: number; rank: number })[] = [];
  for (const person of people) {
    const telegramId = checkableTelegramId(person.telegramId);
    if (!telegramId) continue;
    const expected = new Set(expectedChats(live, person.roleIds).map((c) => c.chat_id));
    for (const chat of live) {
      const row = known.get(rowKey(person.personId, chat.chat_id));
      const fresh = !!row && skipAttemptedMs > 0 && now - checkedAt(row) <= skipAttemptedMs;
      if (fresh && row.status === "member") continue;
      const maxAge = expected.has(chat.chat_id) && row?.status !== "member" ? HOUR : DAY;
      if (force || !row || now - checkedAt(row) > maxAge)
        due.push({
          personId: person.personId,
          telegramId,
          chatId: chat.chat_id,
          at: checkedAt(row),
          rank: (fresh ? 2 : 0) + (expectedFirst && !expected.has(chat.chat_id) ? 1 : 0),
        });
    }
  }
  return due
    .sort((a, b) => a.rank - b.rank || a.at - b.at)
    .slice(0, limit)
    .map(({ personId, telegramId, chatId }) => ({ personId, telegramId, chatId }));
}

async function rowsOf<T>(query: LooseQuery<T[]>): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data ?? [];
}

/** Действующие сотрудники и подменные, которых звали в чаты. */
export async function loadPeople(db: LooseDb, accountId: string, personId?: string): Promise<CheckPerson[]> {
  const members = await fetchAllRows(() => {
    const q = db
      .from<{ user_id: string; role_id: string }[]>("user_venue_roles")
      .select("id,user_id,role_id,venues!inner(account_id)")
      .eq("status", "active")
      .is("fired_at", null)
      .is("venues.archived_at", null)
      .eq("venues.account_id", accountId);
    return personId ? q.eq("user_id", personId) : q;
  });
  const staffRoles = new Map<string, Set<string>>();
  for (const m of members) staffRoles.set(m.user_id, (staffRoles.get(m.user_id) ?? new Set()).add(m.role_id));
  const people: CheckPerson[] = [];
  for (const ids of chunk([...staffRoles.keys()], 100)) {
    const profiles = await rowsOf(db.from<{ id: string; telegram_id: string | null }[]>("profiles").select("id,telegram_id").in("id", ids));
    for (const p of profiles) people.push({ personId: p.id, telegramId: p.telegram_id, roleIds: [...staffRoles.get(p.id)!] });
  }

  const venues = await rowsOf(db.from<{ id: string }[]>("venues").select("id").eq("account_id", accountId).is("archived_at", null));
  const casual = await fetchAllRows(() => {
    const q = db
      .from<{ id: string; role_id: string | null }[]>("payroll_employees")
      .select("id,role_id")
      .eq("account_id", accountId)
      .eq("casual", true)
      .eq("active", true)
      .in("venue_id", venues.map((v) => v.id));
    return personId ? q.eq("id", personId) : q;
  });
  for (const part of chunk(casual, 100)) {
    const ids = part.map((e) => e.id);
    const [contacts, invites] = await Promise.all([
      rowsOf(db.from<{ employee_id: string; telegram_id: string | null }[]>("payroll_casual_contacts").select("employee_id,telegram_id").in("employee_id", ids)),
      // У подменного нет учётной записи: в журнале чатов он записан id своей записи в зарплате.
      fetchAllRows(() =>
        db.from<{ user_id: string }[]>("staff_telegram_actions").select("id,user_id").eq("account_id", accountId).eq("kind", "invite").in("user_id", ids),
      ),
    ]);
    const telegram = new Map(contacts.map((c) => [c.employee_id, c.telegram_id]));
    const invited = new Set(invites.map((i) => i.user_id));
    for (const e of part)
      if (invited.has(e.id)) people.push({ personId: e.id, telegramId: telegram.get(e.id) ?? null, roleIds: e.role_id ? [e.role_id] : [] });
  }
  return people;
}

/** У таблицы нет колонки `id`, поэтому не `fetchAllRows`. */
export async function loadMemberships(db: LooseDb, accountId: string, personId?: string): Promise<MembershipRow[]> {
  const all: MembershipRow[] = [];
  for (let from = 0; ; from += POSTGREST_PAGE_SIZE) {
    let q = db.from<MembershipRow[]>("telegram_chat_memberships").select("person_id,chat_id,status,checked_at,confirmedAt:confirmed_at").eq("account_id", accountId);
    if (personId) q = q.eq("person_id", personId);
    const page = await rowsOf(q.order("person_id").order("chat_id").range(from, from + POSTGREST_PAGE_SIZE - 1));
    all.push(...page);
    if (page.length < POSTGREST_PAGE_SIZE) return all;
  }
}

type Pending = DueCheck & { accountId: string; bot: TelegramBot; at: number };

async function accountChecks(db: LooseDb, loadBot: LoadBot, accountId: string, opts: CheckOptions): Promise<Pending[]> {
  const bot = await loadBot(db, accountId);
  if (!bot) return [];
  const all = await rowsOf(
    db.from<ChatRow[]>("telegram_chats").select("chat_id,title,invite,role_ids,archived_at").eq("account_id", accountId).is("archived_at", null),
  );
  const chats = opts.chatIds ? all.filter((c) => opts.chatIds!.includes(c.chat_id)) : all;
  if (!chats.length) return [];
  const [people, rows] = await Promise.all([loadPeople(db, accountId, opts.personId), loadMemberships(db, accountId, opts.personId)]);
  const known = new Map(rows.map((r) => [rowKey(r.person_id, r.chat_id), r]));
  const only = opts.personIds && new Set(opts.personIds);
  const wanted = only ? people.filter((p) => only.has(p.personId)) : people;
  return dueChecks(wanted, chats, rows, Date.now(), CHECKS_PER_RUN, opts.force, opts).map((check) => ({
    ...check,
    accountId,
    bot,
    at: checkedAt(known.get(rowKey(check.personId, check.chatId))),
  }));
}

type LoadBot = (db: LooseDb, accountId: string) => Promise<TelegramBot | null>;

/** Telegram просит подождать: остальные запросы прохода получили бы тот же отказ. */
function assertNotThrottled(res: { ok: boolean; description?: string }) {
  if (!res.ok && /too many requests/i.test(res.description ?? "")) throw new Error("Telegram: too many requests");
}

/** Бот сам администратор чата — только тогда его «не найден» что-то доказывает. */
async function seesChat(bot: TelegramBot, chatId: string): Promise<boolean> {
  const own = await bot.getOwnMembership(chatId);
  assertNotThrottled(own);
  return own.ok && (own.result?.status === "creator" || own.result?.status === "administrator");
}

/**
 * Исключение из чата подтверждено — прежнее «состоит» больше не верно. Только
 * если исключали тот Telegram, что записан у человека сейчас: уборка старого
 * аккаунта не говорит ничего о новом. Сверяет и пишет функция базы (542).
 */
export async function markRemovedFromChat(db: LooseDb, accountId: string, personId: string, chatId: string, telegramId: string | null) {
  const id = telegramId?.trim();
  if (!id) return;
  const { error } = await db.rpc("telegram_chat_membership_removed", {
    p_account: accountId,
    p_person: personId,
    p_chat: chatId,
    p_telegram_id: id,
  });
  if (error) throw new Error(error.message);
}

/**
 * Один проход проверки: не больше `CHECKS_PER_RUN` запросов, по одному.
 * Сбой организации не мешает остальным; если организация названа явно
 * (`accountId`), ошибка отдаётся вызывающему.
 */
export async function runChatChecks(db: LooseDb, loadBot: LoadBot, opts: CheckOptions): Promise<{ checked: number }> {
  if (Date.now() >= opts.deadline) return { checked: 0 };
  const accounts = opts.accountId
    ? [opts.accountId]
    : (await rowsOf(db.from<{ account_id: string }[]>("organization_telegram_settings").select("account_id"))).map((s) => s.account_id);
  const pending: Pending[] = [];
  for (const accountId of accounts) {
    try {
      pending.push(...(await accountChecks(db, loadBot, accountId, opts)));
    } catch (error) {
      if (opts.accountId) throw error;
      console.error(`[telegram-chats] account ${accountId}:`, error instanceof Error ? error.message : "unknown");
    }
  }
  // Лимит общий: самые давние по всем организациям.
  const order = opts.chatIds;
  // `expectedFirst` — одна организация, порядок уже задан `dueChecks`.
  if (!opts.expectedFirst) pending.sort((a, b) => (order ? order.indexOf(a.chatId) - order.indexOf(b.chatId) : a.at - b.at));

  const botSees = new Map<string, boolean>();
  let checked = 0;
  for (const item of pending.slice(0, CHECKS_PER_RUN)) {
    if (Date.now() >= opts.deadline) break;
    const chatKey = `${item.accountId}\n${item.chatId}`;
    let status: MemberStatus = "unknown";
    // Брошенная ошибка — Telegram не отвечает или просит подождать: пара записывается (иначе заняла бы каждый проход), а проход кончается.
    let outage = false;
    let banned = false;
    try {
      let sees = botSees.get(chatKey);
      if (sees === undefined) {
        sees = await seesChat(item.bot, item.chatId);
        botSees.set(chatKey, sees);
        if (Date.now() >= opts.deadline) break;
      }
      const answer = await item.bot.getChatMember(item.chatId, Number(item.telegramId));
      assertNotThrottled(answer);
      status = classifyForCheck(answer, sees);
      banned = answer.ok && answer.result?.status === "kicked";
    } catch {
      outage = true;
    }
    // Функция базы не пишет, если у человека уже другой Telegram ID, и не затирает определённый ответ «не проверить».
    const saved = await db.rpc("telegram_chat_membership_record", {
      p_account: item.accountId,
      p_person: item.personId,
      p_chat: item.chatId,
      p_status: status,
      p_telegram_id: item.telegramId,
    });
    if (saved.error) {
      if (opts.accountId) throw new Error(saved.error.message);
      console.error(`[telegram-chats] account ${item.accountId}:`, saved.error.message);
    } else if (saved.data) {
      checked++;
      // `saved.data` — у человека всё ещё этот Telegram: бан относится к нему.
      if (banned) await blockBannedChat(db, item.accountId, item.personId, item.chatId)
        .catch((e) => console.error("[telegram-chats] ban:", e instanceof Error ? e.message : "unknown"));
    }
    if (outage) break;
  }
  return { checked };
}
