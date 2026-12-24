import assert from "node:assert/strict";
import test from "node:test";
import type { ChatRow } from "../integrations/telegram-membership.ts";
import type { CheckPerson, MembershipRow } from "./check.ts";
import { chatStateLabel, chatStatuses, chatSummary, hasDiscrepancy, recheckReport } from "./summary.ts";

const NOW = Date.parse("2030-01-10T12:00:00Z");
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();

const chat = (chat_id: string, over: Partial<ChatRow> = {}): ChatRow =>
  ({ chat_id, title: chat_id, invite: true, role_ids: [], archived_at: null, ...over });
const person = (over: Partial<CheckPerson> = {}): CheckPerson => ({ personId: "p1", telegramId: "100", roleIds: ["cook"], ...over });
const row = (chat_id: string, status: MembershipRow["status"], minutesAgo = 5, over: Partial<MembershipRow> = {}): MembershipRow =>
  ({ person_id: "p1", chat_id, status, checked_at: at(minutesAgo), confirmedAt: status === "unknown" ? null : at(minutesAgo), ...over });

test("an expected chat where the person is absent is missing", () => {
  const s = chatSummary(person(), [chat("Бар")], [row("Бар", "absent")]);
  assert.deepEqual([s.missing, s.extra, s.unknown, s.blocked], [["Бар"], [], [], null]);
  assert.equal(hasDiscrepancy(s), true);
});

test("membership outside the role is extra; absence there is nothing", () => {
  const chats = [chat("Кухня", { role_ids: ["chef"] }), chat("Зал", { role_ids: ["waiter"] })];
  const s = chatSummary(person(), chats, [row("Кухня", "member"), row("Зал", "absent")]);
  assert.deepEqual([s.missing, s.extra, s.unknown], [[], ["Кухня"], []]);
  assert.equal(hasDiscrepancy(s), true);
});

test("unknown and never checked are unknown, never missing", () => {
  const s = chatSummary(person(), [chat("Бар"), chat("Объявления")], [row("Бар", "unknown")]);
  assert.deepEqual([s.missing, s.extra, s.unknown], [[], [], ["Бар", "Объявления"]]);
  assert.equal(hasDiscrepancy(s), false);
  assert.equal(s.checkedAt, null);
  const states = chatStatuses(person(), [chat("Бар"), chat("Объявления")], [row("Бар", "unknown")]);
  assert.deepEqual(states.map(chatStateLabel), ["не проверить", "ещё не проверяли"]);
});

test("without a Telegram ID the person is blocked and nothing is listed", () => {
  for (const telegramId of [null, "", "@nick"]) {
    const s = chatSummary(person({ telegramId }), [chat("Бар")], [row("Бар", "absent")]);
    assert.deepEqual(s, { missing: [], extra: [], unknown: [], blocked: "no-id", checkedAt: null });
    assert.equal(hasDiscrepancy(s), true);
  }
});

test("archived chats are ignored", () => {
  const archived = chat("Старый", { archived_at: at(1000) });
  const s = chatSummary(person(), [archived], [row("Старый", "member")]);
  assert.deepEqual(s, { missing: [], extra: [], unknown: [], blocked: null, checkedAt: null });
});

test("checkedAt is the last definite answer, not the last attempt", () => {
  const rows = [row("Бар", "member", 1, { confirmedAt: at(90) }), row("Зал", "member", 40)];
  assert.equal(chatSummary(person(), [chat("Бар"), chat("Зал")], rows).checkedAt, at(40));
});

test("statuses list expected chats and extra memberships, sorted by title", () => {
  const chats = [chat("b"), chat("a", { role_ids: ["chef"] }), chat("c", { role_ids: ["chef"] })];
  const list = chatStatuses(person(), chats, [row("b", "member"), row("a", "member"), row("c", "absent")]);
  assert.deepEqual(list.map((c) => [c.title, chatStateLabel(c)]), [["a", "лишний"], ["b", "состоит"]]);
});

test("recheck report: silent when every pair got a definite answer recently", () => {
  assert.equal(recheckReport([person()], [chat("Бар")], [row("Бар", "member", 1)], NOW), null);
  assert.equal(recheckReport([person({ telegramId: null })], [chat("Бар")], [], NOW), null);
});

test("recheck report: pairs that were not asked, and pairs without an answer", () => {
  const chats = [chat("a"), chat("b"), chat("c")];
  const rows = [row("a", "member", 60), row("b", "member", 1, { confirmedAt: at(60) })];
  assert.equal(
    // Числа отделены неразрывным пробелом.
    recheckReport([person()], chats, rows, NOW)?.replaceAll("\u00a0", " "),
    "Проверено не всё: осталось 2 проверки — нажмите ещё раз через минуту. Telegram не дал ответа на 1 проверку, прежние отметки остались",
  );
});
