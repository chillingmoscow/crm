// Что видит управляющий: кто где не состоит и где состоит лишнее. Правило
// «что положено» — то же, что у проверки (`expectedChats`). Расхождения для таблицы,
// строки на главной и «Вступите в чаты» считаются здесь.
import type { ChatRow } from "../integrations/telegram-membership.ts";
import { countRu } from "../format/plural.ts";
import { blockKey } from "./blocks.ts";
import { isIgnored, WHOLE_PERSON } from "./ignores.ts";
import { checkableTelegramId, expectedChats, RECHECK_FRESH_MS, type CheckPerson, type MembershipRow } from "./check.ts";

/** `unknown` — Telegram не дал ответа, `unchecked` — ещё не спрашивали. */
export type ChatState = "member" | "absent" | "unknown" | "unchecked";
export type ChatStatus = {
  chatId: string;
  title: string;
  expected: boolean;
  /** Состоит в чате не своей должности. Должностям не положен ни один чат (владелец) — лишних нет. */
  extra: boolean;
  state: ChatState;
  confirmedAt: string | null;
  /** Убран управляющим, а ссылка-приглашение в этот чат не отменена. */
  linkLeft?: boolean;
};

/** Решения управляющего, ключи — `blockKey`. */
export type ChatMarks = {
  /** Скрытое в «Чатах» (`telegram_chat_ignores`). */
  hidden: ReadonlySet<string>;
  /** Убран из чата намеренно (`telegram_chat_blocks`). */
  removed: ReadonlySet<string>;
};
export const NO_MARKS: ChatMarks = { hidden: new Set(), removed: new Set() };

export type ChatSummary = {
  /** Расхождения — без скрытого и без чатов, откуда человека убрали намеренно. */
  missing: ChatStatus[];
  extra: ChatStatus[];
  /** Telegram ID нет, а проверять есть что. */
  noId: boolean;
  unknown: ChatStatus[];
  /** Не состоит, потому что убрал управляющий. */
  removed: ChatStatus[];
  /** Скрытые чаты — даже если расхождения в них уже нет. */
  hidden: ChatStatus[];
  /** За человеком не следим совсем. */
  ignored: boolean;
  blocked: "no-id" | null;
  /** Самый давний определённый ответ по положенным чатам (их нет — по всем). */
  checkedAt: string | null;
};

const oldest = (dates: (string | null)[]) =>
  dates.reduce<string | null>((at, d) => (d && (!at || Date.parse(d) < Date.parse(at)) ? d : at), null);

const toStatus = (chat: ChatRow, row: MembershipRow | undefined, expected: ReadonlySet<string>): ChatStatus => ({
  chatId: chat.chat_id,
  title: chat.title || chat.chat_id,
  expected: expected.has(chat.chat_id),
  extra: expected.size > 0 && !expected.has(chat.chat_id) && chat.invite && row?.status === "member",
  state: row?.status ?? "unchecked",
  confirmedAt: row?.confirmedAt ?? null,
});

/**
 * Положенные чаты и другие, где человек состоит; архивные не в счёт. Чат без
 * приглашений по должностям не настроен — он не бывает ни положенным, ни лишним.
 */
export function chatStatuses(person: CheckPerson, chats: ChatRow[], rows: MembershipRow[]): ChatStatus[] {
  if (!checkableTelegramId(person.telegramId)) return [];
  const live = chats.filter((c) => !c.archived_at);
  const expected = new Set(expectedChats(live, person.roleIds).map((c) => c.chat_id));
  const known = new Map(rows.filter((r) => r.person_id === person.personId).map((r) => [r.chat_id, r]));
  const open = new Set(live.filter((c) => !c.invite).map((c) => c.chat_id));
  return live
    .map((c) => toStatus(c, known.get(c.chat_id), expected))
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
      extra: false,
      state: known.get(c.chat_id)?.status ?? ("absent" as const),
      confirmedAt: known.get(c.chat_id)?.confirmedAt ?? null,
    }));
  const left = new Set(pending.map((c) => c.chat_id));
  return [...list, ...added]
    .map((c) => (left.has(c.chatId) ? { ...c, linkLeft: true } : c))
    .sort((a, b) => a.title.localeCompare(b.title, "ru"));
}

/** «Не состоит», о котором стоит напоминать. Одно правило для управляющего и для самого сотрудника. */
export function isMissing(c: { state: ChatState | null; removed: boolean; hidden: boolean }): boolean {
  return c.state === "absent" && !c.removed && !c.hidden;
}

export function chatSummary(person: CheckPerson, chats: ChatRow[], rows: MembershipRow[], marks: ChatMarks = NO_MARKS): ChatSummary {
  const blocked = checkableTelegramId(person.telegramId) ? null : ("no-id" as const);
  const list = chatStatuses(person, chats, rows);
  const live = chats.filter((c) => !c.archived_at);
  const mine = new Map(rows.filter((r) => r.person_id === person.personId).map((r) => [r.chat_id, r]));
  const expected = new Set(expectedChats(live, person.roleIds).map((c) => c.chat_id));

  const hidden = (chatId: string) => isIgnored(marks.hidden, person.personId, chatId);
  const removed = (chatId: string) => marks.removed.has(blockKey(person.personId, chatId));
  const watched = list.filter((c) => !hidden(c.chatId));

  const expectedList = list.filter((c) => c.expected);
  const answered = expectedList.length
    ? expectedList.map((c) => c.confirmedAt)
    : live.map((c) => mine.get(c.chat_id)?.confirmedAt ?? null);
  return {
    missing: watched.filter((c) => c.expected && isMissing({ state: c.state, removed: removed(c.chatId), hidden: false })),
    extra: watched.filter((c) => c.extra),
    noId: blocked !== null && [...expected].some((id) => !hidden(id) && !removed(id)),
    unknown: watched.filter((c) => c.expected && (c.state === "unknown" || c.state === "unchecked")),
    removed: watched.filter((c) => c.expected && c.state === "absent" && removed(c.chatId)),
    hidden: live
      .filter((c) => marks.hidden.has(blockKey(person.personId, c.chat_id)))
      .map((c) => toStatus(c, mine.get(c.chat_id), expected))
      .sort((a, b) => a.title.localeCompare(b.title, "ru")),
    ignored: marks.hidden.has(blockKey(person.personId, WHOLE_PERSON)),
    blocked,
    checkedAt: blocked ? null : oldest(answered),
  };
}

export function hasDiscrepancy(s: ChatSummary): boolean {
  return s.noId || s.missing.length > 0 || s.extra.length > 0;
}

/** Есть что вернуть: скрыт чат или человек целиком. */
export function hasHidden(s: ChatSummary): boolean {
  return s.ignored || s.hidden.length > 0;
}

export function chatStateLabel(c: Pick<ChatStatus, "extra" | "state">): string {
  if (c.state === "member") return c.extra ? "лишний" : "состоит";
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
