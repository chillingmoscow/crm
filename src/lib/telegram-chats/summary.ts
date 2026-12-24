// Что видит управляющий: кто где не состоит и где состоит лишнее. Правило
// «что положено» — то же, что у проверки (`expectedChats`).
import type { ChatRow } from "../integrations/telegram-membership.ts";
import { countRu } from "../format/plural.ts";
import { checkableTelegramId, expectedChats, type CheckPerson, type MembershipRow } from "./check.ts";

/** `unknown` — Telegram не дал ответа, `unchecked` — ещё не спрашивали. */
export type ChatState = "member" | "absent" | "unknown" | "unchecked";
export type ChatStatus = { chatId: string; title: string; expected: boolean; state: ChatState; confirmedAt: string | null };

export type ChatSummary = {
  missing: string[];
  extra: string[];
  unknown: string[];
  blocked: "no-id" | null;
  /** Последний определённый ответ Telegram по этому человеку. */
  checkedAt: string | null;
};

const latest = (a: string | null, b: string | null) => (b && (!a || Date.parse(b) > Date.parse(a)) ? b : a);

/** Положенные чаты и те, где человек состоит лишним; архивные не в счёт. */
export function chatStatuses(person: CheckPerson, chats: ChatRow[], rows: MembershipRow[]): ChatStatus[] {
  if (!checkableTelegramId(person.telegramId)) return [];
  const live = chats.filter((c) => !c.archived_at);
  const expected = new Set(expectedChats(live, person.roleIds).map((c) => c.chat_id));
  const known = new Map(rows.filter((r) => r.person_id === person.personId).map((r) => [r.chat_id, r]));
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
    .filter((c) => c.expected || c.state === "member")
    .sort((a, b) => a.title.localeCompare(b.title, "ru"));
}

export function chatSummary(person: CheckPerson, chats: ChatRow[], rows: MembershipRow[]): ChatSummary {
  const blocked = checkableTelegramId(person.telegramId) ? null : ("no-id" as const);
  const list = chatStatuses(person, chats, rows);
  const titles = (keep: (c: ChatStatus) => boolean) => list.filter(keep).map((c) => c.title);
  return {
    missing: titles((c) => c.expected && c.state === "absent"),
    extra: titles((c) => !c.expected),
    unknown: titles((c) => c.expected && (c.state === "unknown" || c.state === "unchecked")),
    blocked,
    checkedAt: list.reduce<string | null>((at, c) => latest(at, c.confirmedAt), null),
  };
}

export function hasDiscrepancy(s: ChatSummary): boolean {
  return s.blocked !== null || s.missing.length > 0 || s.extra.length > 0;
}

export function chatStateLabel(c: Pick<ChatStatus, "expected" | "state">): string {
  if (c.state === "member") return c.expected ? "состоит" : "лишний";
  if (c.state === "absent") return "не состоит";
  return c.state === "unknown" ? "не проверить" : "ещё не проверяли";
}

/** Проверенное не раньше этого считаем свежим: несколько нажатий подряд складываются. */
const FRESH_MS = 10 * 60_000;

/** Что сказать после «Проверить сейчас»; `null` — проверено всё. */
export function recheckReport(people: CheckPerson[], chats: ChatRow[], rows: MembershipRow[], now: number): string | null {
  const known = new Map(rows.map((r) => [`${r.person_id}\n${r.chat_id}`, r]));
  const live = chats.filter((c) => !c.archived_at);
  let left = 0;
  let silent = 0;
  for (const person of people) {
    if (!checkableTelegramId(person.telegramId)) continue;
    for (const chat of live) {
      const row = known.get(`${person.personId}\n${chat.chat_id}`);
      if (!row || now - Date.parse(row.checked_at) > FRESH_MS) left++;
      else if (!row.confirmedAt || Date.parse(row.confirmedAt) < Date.parse(row.checked_at)) silent++;
    }
  }
  const notes = [];
  if (left) notes.push(`Проверено не всё: осталось ${countRu(left, "проверка", "проверки", "проверок")} — нажмите ещё раз через минуту`);
  if (silent) notes.push(`Telegram не дал ответа на ${countRu(silent, "проверку", "проверки", "проверок")}, прежние отметки остались`);
  return notes.length ? notes.join(". ") : null;
}
