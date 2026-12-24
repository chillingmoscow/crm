// Что видит управляющий: кто где не состоит и где состоит лишнее. Правило
// «что положено» — то же, что у проверки (`expectedChats`).
import type { ChatRow } from "../integrations/telegram-membership.ts";
import { countRu } from "../format/plural.ts";
import { checkableTelegramId, expectedChats, RECHECK_FRESH_MS, type CheckPerson, type MembershipRow } from "./check.ts";

/** `unknown` — Telegram не дал ответа, `unchecked` — ещё не спрашивали. */
export type ChatState = "member" | "absent" | "unknown" | "unchecked";
export type ChatStatus = {
  chatId: string;
  title: string;
  expected: boolean;
  state: ChatState;
  confirmedAt: string | null;
  /** Убран управляющим, а ссылка-приглашение в этот чат не отменена. */
  linkLeft?: boolean;
};

export type ChatSummary = {
  missing: string[];
  extra: string[];
  unknown: string[];
  blocked: "no-id" | null;
  /** Самый давний определённый ответ по положенным чатам (их нет — по всем). */
  checkedAt: string | null;
};

const oldest = (dates: (string | null)[]) =>
  dates.reduce<string | null>((at, d) => (d && (!at || Date.parse(d) < Date.parse(at)) ? d : at), null);

/**
 * Положенные чаты и те, где человек состоит лишним; архивные не в счёт. Чат без
 * приглашений по должностям не настроен — он не бывает ни положенным, ни лишним.
 */
export function chatStatuses(person: CheckPerson, chats: ChatRow[], rows: MembershipRow[]): ChatStatus[] {
  if (!checkableTelegramId(person.telegramId)) return [];
  const live = chats.filter((c) => !c.archived_at);
  const expected = new Set(expectedChats(live, person.roleIds).map((c) => c.chat_id));
  const known = new Map(rows.filter((r) => r.person_id === person.personId).map((r) => [r.chat_id, r]));
  const open = new Set(live.filter((c) => !c.invite).map((c) => c.chat_id));
  return live
    .map((c) => {
      const row = known.get(c.chat_id);
      return {
        chatId: c.chat_id,
        title: c.title || c.chat_id,
        expected: expected.has(c.chat_id),
        state: row?.status ?? ("unchecked" as const),
        confirmedAt: row?.confirmedAt ?? null,
      };
    })
    .filter((c) => c.expected || (c.state === "member" && !open.has(c.chatId)))
    .sort((a, b) => a.title.localeCompare(b.title, "ru"));
}

/**
 * Карточка сотрудника: чат с запретом и неотменённой ссылкой остаётся в списке,
 * даже если человек в нём уже не состоит и чат не его должности, — там повтор отмены.
 */
export function withPendingLinks(
  list: ChatStatus[],
  chats: ChatRow[],
  rows: MembershipRow[],
  personId: string,
  blocked: ReadonlySet<string>,
  invited: ReadonlySet<string>,
): ChatStatus[] {
  const pending = chats.filter((c) => !c.archived_at && blocked.has(c.chat_id) && invited.has(c.chat_id));
  const shown = new Set(list.map((c) => c.chatId));
  const known = new Map(rows.filter((r) => r.person_id === personId).map((r) => [r.chat_id, r]));
  const added = pending
    .filter((c) => !shown.has(c.chat_id))
    .map((c) => ({
      chatId: c.chat_id,
      title: c.title || c.chat_id,
      expected: false,
      state: known.get(c.chat_id)?.status ?? ("absent" as const),
      confirmedAt: known.get(c.chat_id)?.confirmedAt ?? null,
    }));
  const left = new Set(pending.map((c) => c.chat_id));
  return [...list, ...added]
    .map((c) => (left.has(c.chatId) ? { ...c, linkLeft: true } : c))
    .sort((a, b) => a.title.localeCompare(b.title, "ru"));
}

export function chatSummary(person: CheckPerson, chats: ChatRow[], rows: MembershipRow[]): ChatSummary {
  const blocked = checkableTelegramId(person.telegramId) ? null : ("no-id" as const);
  const list = chatStatuses(person, chats, rows);
  const expected = list.filter((c) => c.expected);
  const live = new Set(chats.filter((c) => !c.archived_at).map((c) => c.chat_id));
  const answered = expected.length
    ? expected.map((c) => c.confirmedAt)
    : rows.filter((r) => r.person_id === person.personId && live.has(r.chat_id)).map((r) => r.confirmedAt);
  const titles = (keep: (c: ChatStatus) => boolean) => list.filter(keep).map((c) => c.title);
  return {
    missing: titles((c) => c.expected && c.state === "absent"),
    extra: titles((c) => !c.expected),
    unknown: titles((c) => c.expected && (c.state === "unknown" || c.state === "unchecked")),
    blocked,
    checkedAt: blocked ? null : oldest(answered),
  };
}

/** Кто точно не состоит хотя бы в одном положенном чате; «не проверить» и «ещё не проверяли» не в счёт. */
export function notJoined<P extends CheckPerson>(people: P[], chats: ChatRow[], rows: MembershipRow[]): P[] {
  return people.filter((p) => chatSummary(p, chats, rows).missing.length > 0);
}

export function hasDiscrepancy(s: ChatSummary): boolean {
  return s.blocked !== null || s.missing.length > 0 || s.extra.length > 0;
}

export function chatStateLabel(c: Pick<ChatStatus, "expected" | "state">): string {
  if (c.state === "member") return c.expected ? "состоит" : "лишний";
  if (c.state === "absent") return "не состоит";
  return c.state === "unknown" ? "не проверить" : "ещё не проверяли";
}

/**
 * Что сказать после «Проверить сейчас»; `null` — проверено всё. `before` — строки
 * до нажатия: по ним видно, какие недавние «не состоит» и «не проверить» заново
 * не спрашивали.
 */
export function recheckReport(
  people: CheckPerson[],
  chats: ChatRow[],
  rows: MembershipRow[],
  before: MembershipRow[],
  now: number,
): string | null {
  const keyed = (list: MembershipRow[]) => new Map(list.map((r) => [`${r.person_id}\n${r.chat_id}`, r]));
  const known = keyed(rows);
  const previous = keyed(before);
  const live = chats.filter((c) => !c.archived_at);
  let left = 0;
  let silent = 0;
  let recent = 0;
  for (const person of people) {
    if (!checkableTelegramId(person.telegramId)) continue;
    for (const chat of live) {
      const row = known.get(`${person.personId}\n${chat.chat_id}`);
      if (!row || now - Date.parse(row.checked_at) > RECHECK_FRESH_MS) left++;
      else if (row.status !== "member" && previous.get(`${person.personId}\n${chat.chat_id}`)?.checked_at === row.checked_at) recent++;
      else if (!row.confirmedAt || Date.parse(row.confirmedAt) < Date.parse(row.checked_at)) silent++;
    }
  }
  const notes = [];
  if (left) notes.push(`Проверено не всё: осталось ${countRu(left, "проверка", "проверки", "проверок")} — нажмите ещё раз через минуту`);
  if (silent) notes.push(`Telegram не дал ответа на ${countRu(silent, "проверку", "проверки", "проверок")}, прежние отметки остались`);
  if (recent)
    notes.push(`Недавние отметки заново не спрашивали: ${countRu(recent, "проверка", "проверки", "проверок")} моложе 10 минут`);
  return notes.length ? notes.join(". ") : null;
}
