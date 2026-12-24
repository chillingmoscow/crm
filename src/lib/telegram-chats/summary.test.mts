import assert from "node:assert/strict";
import test from "node:test";
import type { ChatRow } from "../integrations/telegram-membership.ts";
import type { CheckPerson, MembershipRow } from "./check.ts";
import { chatStateLabel, chatStatuses, chatSummary, hasDiscrepancy, notJoined, recheckReport } from "./summary.ts";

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

test("a chat without invitations is not set up for roles: never extra, never missing", () => {
  const chats = [chat("Общий", { invite: false }), chat("Склад", { invite: false, role_ids: ["cook"] })];
  const s = chatSummary(person(), chats, [row("Общий", "member"), row("Склад", "absent")]);
  assert.deepEqual([s.missing, s.extra, s.unknown], [[], [], []]);
  assert.equal(hasDiscrepancy(s), false);
  assert.deepEqual(chatStatuses(person(), chats, [row("Общий", "member")]), []);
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

test("checkedAt is the oldest definite answer among expected chats", () => {
  const chats = [chat("Бар"), chat("Зал"), chat("Кухня", { role_ids: ["chef"] })];
  const rows = [row("Бар", "member", 1, { confirmedAt: at(90) }), row("Зал", "member", 1), row("Кухня", "member", 1, { confirmedAt: at(500) })];
  // Чат не по должности и свежесть попытки не в счёт.
  assert.equal(chatSummary(person(), chats, rows).checkedAt, at(90));
  // Ни разу не отвеченный положенный чат показывается отдельно, дату не стирает.
  assert.equal(chatSummary(person(), chats, [rows[1]]).checkedAt, at(1));
});

test("with no expected chats checkedAt is the oldest among all live chats", () => {
  const chats = [chat("a", { role_ids: ["chef"] }), chat("b", { invite: false }), chat("old", { archived_at: at(1) })];
  const rows = [row("a", "absent", 30), row("b", "member", 70), row("old", "member", 900)];
  assert.equal(chatSummary(person(), chats, rows).checkedAt, at(70));
});

test("statuses list expected chats and extra memberships, sorted by title", () => {
  const chats = [chat("b"), chat("a", { role_ids: ["chef"] }), chat("c", { role_ids: ["chef"] })];
  const list = chatStatuses(person(), chats, [row("b", "member"), row("a", "member"), row("c", "absent")]);
  assert.deepEqual(list.map((c) => [c.title, chatStateLabel(c)]), [["a", "лишний"], ["b", "состоит"]]);
});

test("recheck report: silent when every pair got a definite answer recently", () => {
  assert.equal(recheckReport([person()], [chat("Бар")], [row("Бар", "member", 1)], [], NOW), null);
  assert.equal(recheckReport([person({ telegramId: null })], [chat("Бар")], [], [], NOW), null);
});

test("recheck report: pairs that were not asked, and pairs without an answer", () => {
  const chats = [chat("a"), chat("b"), chat("c")];
  const rows = [row("a", "member", 60), row("b", "member", 1, { confirmedAt: at(60) })];
  assert.equal(
    // Числа отделены неразрывным пробелом.
    recheckReport([person()], chats, rows, [], NOW)?.replaceAll("\u00a0", " "),
    "Проверено не всё: осталось 2 проверки — нажмите ещё раз через минуту. Telegram не дал ответа на 1 проверку, прежние отметки остались",
  );
});

test("recheck report: a recent absent mark that was not asked again is not «all checked»", () => {
  const chats = [chat("a")];
  const old = [row("a", "absent", 2)];
  assert.equal(
    recheckReport([person()], chats, old, old, NOW)?.replaceAll("\u00a0", " "),
    "Недавние отметки заново не спрашивали: 1 проверка моложе 10 минут",
  );
  assert.equal(recheckReport([person()], chats, [row("a", "absent", 0)], old, NOW), null);
});

test("не вступили — только те, кого точно нет в положенном чате", () => {
  const chats = [chat("Бар"), chat("Кухня", { role_ids: ["chef"] })];
  const people = [
    person({ personId: "absent" }), person({ personId: "member" }), person({ personId: "unknown" }),
    person({ personId: "unchecked" }), person({ personId: "no-id", telegramId: null }), person({ personId: "extra" }),
  ];
  const of = (person_id: string, chatId: string, status: MembershipRow["status"]) => row(chatId, status, 5, { person_id });
  const rows = [
    of("absent", "Бар", "absent"), of("member", "Бар", "member"), of("member", "Кухня", "absent"), of("unknown", "Бар", "unknown"),
    of("no-id", "Бар", "absent"), of("extra", "Бар", "member"), of("extra", "Кухня", "member"),
  ];
  assert.deepEqual(notJoined(people, chats, rows).map((p) => p.personId), ["absent"]);
});
