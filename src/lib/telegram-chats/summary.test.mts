import assert from "node:assert/strict";
import test from "node:test";
import type { ChatRow } from "../integrations/telegram-membership.ts";
import type { CheckPerson, MembershipRow } from "./check.ts";
import { blockKey } from "./blocks.ts";
import { WHOLE_PERSON } from "./ignores.ts";
import { chatStateLabel, chatStatuses, chatSummary, hasDiscrepancy, hasHidden, recheckReport, type ChatStatus } from "./summary.ts";

const NOW = Date.parse("2030-01-10T12:00:00Z");
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();

const chat = (chat_id: string, over: Partial<ChatRow> = {}): ChatRow =>
  ({ chat_id, title: chat_id, invite: true, role_ids: [], archived_at: null, ...over });
const person = (over: Partial<CheckPerson> = {}): CheckPerson => ({ personId: "p1", telegramId: "100", roleIds: ["cook"], ...over });
const row = (chat_id: string, status: MembershipRow["status"], minutesAgo = 5, over: Partial<MembershipRow> = {}): MembershipRow =>
  ({ person_id: "p1", chat_id, status, checked_at: at(minutesAgo), confirmedAt: status === "unknown" ? null : at(minutesAgo), ...over });

const titles = (list: ChatStatus[]) => list.map((c) => c.title);
const lists = (s: ReturnType<typeof chatSummary>) => [titles(s.missing), titles(s.extra), titles(s.unknown)];
/** `hidden` — чаты, скрытые управляющим (`*` — человек целиком), `removed` — откуда он убрал намеренно. */
const marks = (hidden: string[], removed: string[] = []) =>
  ({ hidden: new Set(hidden.map((c) => blockKey("p1", c))), removed: new Set(removed.map((c) => blockKey("p1", c))) });

test("an expected chat where the person is absent is missing", () => {
  const s = chatSummary(person(), [chat("Бар")], [row("Бар", "absent")]);
  assert.deepEqual([...lists(s), s.blocked], [["Бар"], [], [], null]);
  assert.equal(hasDiscrepancy(s), true);
});

test("a chat without invitations is not set up for roles: never extra, never missing", () => {
  const chats = [chat("Общий", { invite: false }), chat("Склад", { invite: false, role_ids: ["cook"] })];
  const s = chatSummary(person(), chats, [row("Общий", "member"), row("Склад", "absent")]);
  assert.deepEqual(lists(s), [[], [], []]);
  assert.equal(hasDiscrepancy(s), false);
  assert.deepEqual(chatStatuses(person(), chats, [row("Общий", "member")]), []);
});

test("membership outside the role is extra; absence there is nothing", () => {
  const chats = [chat("Кухня", { role_ids: ["chef"] }), chat("Зал", { role_ids: ["waiter"] }), chat("Бар")];
  const s = chatSummary(person(), chats, [row("Кухня", "member"), row("Зал", "absent"), row("Бар", "member")]);
  assert.deepEqual(lists(s), [[], ["Кухня"], []]);
  assert.equal(hasDiscrepancy(s), true);
});

test("unknown and never checked are unknown, never missing", () => {
  const s = chatSummary(person(), [chat("Бар"), chat("Объявления")], [row("Бар", "unknown")]);
  assert.deepEqual(lists(s), [[], [], ["Бар", "Объявления"]]);
  assert.equal(hasDiscrepancy(s), false);
  assert.equal(s.checkedAt, null);
  const states = chatStatuses(person(), [chat("Бар"), chat("Объявления")], [row("Бар", "unknown")]);
  assert.deepEqual(states.map(chatStateLabel), ["не проверить", "ещё не проверяли"]);
});

test("without a Telegram ID the person is blocked and nothing is listed", () => {
  for (const telegramId of [null, "", "@nick"]) {
    const s = chatSummary(person({ telegramId }), [chat("Бар")], [row("Бар", "absent")]);
    assert.deepEqual([lists(s), s.blocked, s.noId, s.checkedAt], [[[], [], []], "no-id", true, null]);
    assert.equal(hasDiscrepancy(s), true);
  }
});

test("archived chats are ignored", () => {
  const archived = chat("Старый", { archived_at: at(1000) });
  const s = chatSummary(person(), [archived], [row("Старый", "member")]);
  assert.deepEqual([lists(s), s.blocked, s.checkedAt], [[[], [], []], null, null]);
  assert.equal(hasDiscrepancy(s), false);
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

test("карточка: у должностей нет чатов — чаты, где человек состоит, видны с «состоит», а не «лишний»", () => {
  const chats = [chat("Кухня", { role_ids: ["chef"] }), chat("Зал", { role_ids: ["waiter"] }), chat("Общий", { invite: false })];
  const rows = [row("Кухня", "member"), row("Зал", "absent"), row("Общий", "member")];
  const label = (roleIds: string[]) => chatStatuses(person({ roleIds }), chats, rows).map((c) => [c.title, chatStateLabel(c), c.extra]);
  assert.deepEqual(label(["owner"]), [["Кухня", "состоит", false]]);
  assert.deepEqual(label(["waiter"]), [["Зал", "не состоит", false], ["Кухня", "лишний", true]]);
});

test("у должностей нет ни одного чата — в расхождениях лишних не бывает, и без Telegram ID человек в порядке", () => {
  const chats = [chat("Кухня", { role_ids: ["chef"] }), chat("Зал", { role_ids: ["waiter"] })];
  const owner = chatSummary(person({ roleIds: ["owner"] }), chats, [row("Кухня", "member"), row("Зал", "member")]);
  assert.deepEqual([lists(owner), hasDiscrepancy(owner)], [[[], [], []], false]);
  const noId = chatSummary(person({ roleIds: ["owner"], telegramId: null }), chats, []);
  assert.deepEqual([noId.blocked, noId.noId, hasDiscrepancy(noId)], ["no-id", false, false]);
  // Одной из должностей чат положен — остальные снова лишние.
  assert.deepEqual(lists(chatSummary(person({ roleIds: ["owner", "chef"] }), chats, [row("Кухня", "member"), row("Зал", "member")])), [[], ["Зал"], []]);
});

test("скрытый чат — не расхождение, остальные остаются", () => {
  const chats = [chat("Бар"), chat("Досуг"), chat("Кухня", { role_ids: ["chef"] }), chat("Новости")];
  const rows = [row("Бар", "absent"), row("Досуг", "absent"), row("Кухня", "member")];
  const some = chatSummary(person(), chats, rows, marks(["Досуг", "Кухня", "Новости"]));
  assert.deepEqual(lists(some), [["Бар"], [], []]);
  assert.deepEqual(titles(some.hidden), ["Досуг", "Кухня", "Новости"]);
  assert.equal(hasDiscrepancy(some), true);
  const all = chatSummary(person(), chats, rows, marks(["Бар", "Досуг", "Кухня"]));
  assert.deepEqual([hasDiscrepancy(all), hasHidden(all)], [false, true]);
});

test("скрытое видно, даже когда расхождения уже нет; архивного чата — нет", () => {
  const chats = [chat("Бар"), chat("Кухня", { role_ids: ["chef"] }), chat("Старый", { archived_at: at(1) })];
  const s = chatSummary(person(), chats, [row("Бар", "member"), row("Кухня", "absent")], marks(["Бар", "Кухня", "Старый"]));
  assert.deepEqual(s.hidden.map((c) => [c.title, c.expected, c.state]), [["Бар", true, "member"], ["Кухня", false, "absent"]]);
});

test("за человеком не следим — расхождений нет, и без Telegram ID тоже", () => {
  const chats = [chat("Бар"), chat("Кухня", { role_ids: ["chef"] })];
  const s = chatSummary(person(), chats, [row("Бар", "absent"), row("Кухня", "member")], marks([WHOLE_PERSON]));
  assert.deepEqual([lists(s), s.ignored, hasDiscrepancy(s), hasHidden(s)], [[[], [], []], true, false, true]);
  assert.equal(hasDiscrepancy(chatSummary(person({ telegramId: null }), chats, [], marks([WHOLE_PERSON]))), false);
});

test("чужие отметки человека не касаются", () => {
  const other = { hidden: new Set([blockKey("p2", "Бар"), blockKey("p2", WHOLE_PERSON)]), removed: new Set([blockKey("p2", "Бар")]) };
  const s = chatSummary(person(), [chat("Бар")], [row("Бар", "absent")], other);
  assert.deepEqual([titles(s.missing), hasHidden(s)], [["Бар"], false]);
});

test("убранный намеренно не «не состоит»; лишним он быть может", () => {
  const chats = [chat("Бар"), chat("Зал"), chat("Кухня", { role_ids: ["chef"] })];
  const s = chatSummary(person(), chats, [row("Бар", "absent"), row("Зал", "member"), row("Кухня", "member")], marks([], ["Бар", "Кухня"]));
  assert.deepEqual([lists(s), titles(s.removed)], [[[], ["Кухня"], []], ["Бар"]]);
});

test("нет Telegram ID — расхождение, пока есть хоть один не скрытый положенный чат", () => {
  const chats = [chat("Бар"), chat("Зал")];
  const s = (hidden: string[]) => hasDiscrepancy(chatSummary(person({ telegramId: null }), chats, [], marks(hidden)));
  assert.deepEqual([s(["Бар"]), s(["Бар", "Зал"])], [true, false]);
});
