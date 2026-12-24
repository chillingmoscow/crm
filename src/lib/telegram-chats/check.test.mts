import assert from "node:assert/strict";
import test from "node:test";
import type { TelegramBot } from "../integrations/telegram-bot.ts";
import type { ChatRow } from "../integrations/telegram-membership.ts";
import type { LooseDb } from "../supabase/loose.ts";
import { CHECKS_PER_RUN, classifyForCheck, dueChecks, markRemovedFromChat, mergeStatus, runChatChecks, type CheckPerson, type MembershipRow } from "./check.ts";

const HOUR = 3_600_000;
const NOW = Date.parse("2030-01-10T12:00:00Z");
const at = (ago: number) => new Date(NOW - ago).toISOString();

const chat = (chat_id: string, over: Partial<ChatRow> = {}): ChatRow =>
  ({ chat_id, title: chat_id, invite: true, role_ids: [], archived_at: null, ...over });
const person = (personId: string, over: Partial<CheckPerson> = {}): CheckPerson =>
  ({ personId, telegramId: "100", roleIds: ["cook"], ...over });
const row = (chat_id: string, status: MembershipRow["status"], ago: number, person_id = "p1"): MembershipRow =>
  ({ person_id, chat_id, status, checked_at: at(ago), confirmedAt: null });
const ids = (list: { chatId: string }[]) => list.map((c) => c.chatId);

test("member not found is absent only when the bot sees the chat", () => {
  const res = { ok: false, description: "Bad Request: member not found" };
  assert.equal(classifyForCheck(res, true), "absent");
  assert.equal(classifyForCheck(res, false), "unknown");
});

test("user not found stays unknown; ordinary answers are classified as before", () => {
  assert.equal(classifyForCheck({ ok: false, description: "Bad Request: user not found" }, true), "unknown");
  assert.equal(classifyForCheck({ ok: true, result: { status: "member" } }, false), "member");
  assert.equal(classifyForCheck({ ok: true, result: { status: "left" } }, true), "absent");
});

test("an unknown answer never replaces a definite one", () => {
  assert.equal(mergeStatus("member", "unknown"), "member");
  assert.equal(mergeStatus(null, "unknown"), "unknown");
  assert.equal(mergeStatus("absent", "unknown"), "absent");
  assert.equal(mergeStatus("unknown", "unknown"), "unknown");
  assert.equal(mergeStatus("member", "absent"), "absent");
  assert.equal(mergeStatus("absent", "member"), "member");
});

test("a pair without a row is due at once; a person without an ID never", () => {
  assert.deepEqual(dueChecks([person("p1")], [chat("a")], [], NOW, 30), [{ personId: "p1", telegramId: "100", chatId: "a" }]);
  assert.deepEqual(dueChecks([person("p1", { telegramId: null })], [chat("a")], [], NOW, 30), []);
  assert.deepEqual(dueChecks([person("p1", { telegramId: "abc" })], [chat("a")], [], NOW, 30, true), []);
});

test("an expected chat without membership is due after an hour", () => {
  const chats = [chat("old"), chat("fresh"), chat("unk")];
  const rows = [row("old", "absent", HOUR + 60_000), row("fresh", "absent", HOUR - 60_000), row("unk", "unknown", 2 * HOUR)];
  assert.deepEqual(ids(dueChecks([person("p1")], chats, rows, NOW, 30)), ["unk", "old"]);
});

test("members and unexpected chats are due after a day", () => {
  const chats = [chat("mine"), chat("mine-old"), chat("extra", { role_ids: ["bar"] }), chat("extra-old", { invite: false })];
  const rows = [
    row("mine", "member", 23 * HOUR), row("mine-old", "member", 25 * HOUR),
    row("extra", "absent", 2 * HOUR), row("extra-old", "absent", 25 * HOUR + 1),
  ];
  assert.deepEqual(ids(dueChecks([person("p1")], chats, rows, NOW, 30)), ["extra-old", "mine-old"]);
});

test("expected chats are the union over the person's roles", () => {
  const chats = [chat("cook", { role_ids: ["cook"] }), chat("bar", { role_ids: ["bar"] })];
  const rows = [row("cook", "absent", 2 * HOUR), row("bar", "absent", 2 * HOUR)];
  assert.deepEqual(ids(dueChecks([person("p1", { roleIds: ["cook", "bar"] })], chats, rows, NOW, 30)), ["cook", "bar"]);
});

test("archived chats are skipped; the limit keeps the oldest, new pairs first", () => {
  const chats = [chat("a"), chat("b"), chat("new"), chat("gone", { archived_at: at(0) })];
  const rows = [row("a", "absent", 2 * HOUR), row("b", "absent", 5 * HOUR)];
  assert.deepEqual(ids(dueChecks([person("p1")], chats, rows, NOW, 2)), ["new", "b"]);
});

test("force ignores age", () => {
  assert.deepEqual(ids(dueChecks([person("p1")], [chat("a")], [row("a", "member", 1)], NOW, 30, true)), ["a"]);
});

// ---- runChatChecks against an in-memory database and bot ----

type Row = Record<string, unknown>;

function fakeDb(tables: Record<string, Row[]>, failing: string[] = []) {
  const get = (r: Row, path: string) => path.split(".").reduce<unknown>((v, k) => (v as Row | null)?.[k], r);
  const db = {
    from(table: string) {
      const filters: ((r: Row) => boolean)[] = [];
      let range: [number, number] = [0, 999];
      let account: unknown;
      const matched = () => (tables[table] ?? []).filter((r) => filters.every((keep) => keep(r)));
      const result = () => {
        return table === "telegram_chats" && failing.includes(account as string)
          ? { data: null, error: { message: "boom" } }
          : { data: matched().slice(range[0], range[1] + 1), error: null };
      };
      const q = {
        select: () => q,
        order: () => q,
        eq: (c: string, v: unknown) => {
          if (c === "account_id") account = v;
          filters.push((r) => get(r, c) === undefined || get(r, c) === v);
          return q;
        },
        is: (c: string) => (filters.push((r) => get(r, c) == null), q),
        in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(get(r, c))), q),
        range: (a: number, b: number) => ((range = [a, b]), q),
        then: (done: (v: unknown) => unknown) => Promise.resolve(result()).then(done),
      };
      return q;
    },
    rpc(fn: string, a: Record<string, string>) {
      if (fn === "telegram_chat_membership_removed") {
        const current = (tables.profiles ?? []).some((p) => p.id === a.p_person && p.telegram_id === a.p_telegram_id);
        const row = (tables.telegram_chat_memberships ?? []).find((r) => r.account_id === a.p_account && r.person_id === a.p_person && r.chat_id === a.p_chat);
        if (current && row) Object.assign(row, { status: "absent", confirmed_at: new Date().toISOString() });
        return Promise.resolve({ data: current && !!row, error: null });
      }
      assert.equal(fn, "telegram_chat_membership_record");
      const rows = (tables.telegram_chat_memberships ??= []);
      const found = rows.find((r) => r.account_id === a.p_account && r.person_id === a.p_person && r.chat_id === a.p_chat);
      const target = found ?? { account_id: a.p_account, person_id: a.p_person, chat_id: a.p_chat, status: a.p_status };
      if (!found) rows.push(target);
      target.status = mergeStatus(target.status as MembershipRow["status"], a.p_status as MembershipRow["status"]);
      target.checked_at = new Date().toISOString();
      return Promise.resolve({ data: true, error: null });
    },
  };
  return db as unknown as LooseDb;
}

const staff = (account: string, user_id: string, role_id = "cook") =>
  ({ id: `${user_id}-${role_id}`, user_id, role_id, status: "active", fired_at: null, venues: { account_id: account, archived_at: null } });
const chatRow = (account_id: string, chat_id: string) => ({ account_id, ...chat(chat_id) });

function tables(over: Record<string, Row[]> = {}): Record<string, Row[]> {
  return {
    organization_telegram_settings: [{ account_id: "org" }],
    telegram_chats: [chatRow("org", "a")],
    user_venue_roles: [staff("org", "u1")],
    profiles: [{ id: "u1", telegram_id: "100" }],
    venues: [{ id: "v", account_id: "org", archived_at: null }],
    payroll_employees: [],
    payroll_casual_contacts: [],
    staff_telegram_actions: [],
    telegram_chat_memberships: [],
    ...over,
  };
}

function fakeBot(answer: (chatId: string, userId: number) => Promise<unknown>, own = "administrator", ownFails = false) {
  const calls: string[] = [];
  let ownCalls = 0;
  const bot = {
    getChatMember: (chatId: string, userId: number) => (calls.push(`${chatId}:${userId}`), answer(chatId, userId)),
    getOwnMembership: async () => {
      ownCalls++;
      if (ownFails) throw new Error("network");
      return { ok: true, result: { status: own } };
    },
  } as unknown as TelegramBot;
  return { bot, calls, ownCalls: () => ownCalls };
}

const run = (t: Record<string, Row[]>, bot: TelegramBot | null, opts: Partial<Parameters<typeof runChatChecks>[2]> = {}, failing: string[] = []) =>
  runChatChecks(fakeDb(t, failing), async () => bot, { deadline: Date.now() + 60_000, ...opts });
const memberships = (t: Record<string, Row[]>) =>
  t.telegram_chat_memberships.map((r) => `${r.person_id}:${r.chat_id}:${r.status}`).sort();
const member = async () => ({ ok: true, result: { status: "member" } });

test("writes a result per pair, asks about the bot once per chat", async () => {
  const t = tables({
    user_venue_roles: [staff("org", "u1"), staff("org", "u1", "bar"), staff("org", "u2"), staff("org", "u3")],
    profiles: [{ id: "u1", telegram_id: "100" }, { id: "u2", telegram_id: " 200 " }, { id: "u3", telegram_id: null }],
  });
  const f = fakeBot(member);
  assert.deepEqual(await run(t, f.bot), { checked: 2 });
  assert.deepEqual(f.calls.sort(), ["a:100", "a:200"]);
  assert.equal(f.ownCalls(), 1);
  assert.deepEqual(memberships(t), ["u1:a:member", "u2:a:member"]);
});

test("casual workers are checked only with an ID and an invitation record", async () => {
  const casual = (id: string) => ({ id, account_id: "org", venue_id: "v", role_id: "cook", casual: true, active: true });
  const t = tables({
    user_venue_roles: [],
    payroll_employees: [casual("invited"), casual("not-invited"), casual("no-id")],
    payroll_casual_contacts: [{ employee_id: "invited", telegram_id: "1" }, { employee_id: "not-invited", telegram_id: "2" }],
    staff_telegram_actions: [
      { id: "1", account_id: "org", user_id: "invited", kind: "invite" },
      { id: "2", account_id: "org", user_id: "not-invited", kind: "remove" },
      { id: "3", account_id: "org", user_id: "no-id", kind: "invite" },
    ],
  });
  assert.deepEqual(await run(t, fakeBot(member).bot), { checked: 1 });
  assert.deepEqual(memberships(t), ["invited:a:member"]);
});

test("a thrown or unknown answer keeps member but still moves checked_at", async () => {
  const old = new Date(Date.now() - 48 * HOUR).toISOString();
  const t = tables({ telegram_chat_memberships: [{ account_id: "org", person_id: "u1", chat_id: "a", status: "member", checked_at: old }] });
  const f = fakeBot(async () => { throw new Error("network"); });
  assert.deepEqual(await run(t, f.bot), { checked: 1 });
  assert.deepEqual(memberships(t), ["u1:a:member"]);
  assert.notEqual(t.telegram_chat_memberships[0].checked_at, old);
});

test("a broken chat does not occupy the next run", async () => {
  const chats = Array.from({ length: CHECKS_PER_RUN + 5 }, (_, i) => chatRow("org", `c${i}`));
  const t = tables({ telegram_chats: chats });
  const f = fakeBot(async () => ({ ok: false, description: "Bad Request: chat not found" }));
  assert.deepEqual(await run(t, f.bot), { checked: CHECKS_PER_RUN });
  assert.deepEqual(await run(t, f.bot), { checked: 5 });
});

test("nothing is called past the deadline", async () => {
  const f = fakeBot(member);
  assert.deepEqual(await run(tables(), f.bot, { deadline: Date.now() - 1 }), { checked: 0 });
  assert.equal(f.calls.length + f.ownCalls(), 0);
});

test("accountId and personId narrow the scope; no bot means no rows", async () => {
  const t = tables({
    organization_telegram_settings: [{ account_id: "org" }, { account_id: "other" }],
    telegram_chats: [chatRow("org", "a"), chatRow("other", "b")],
    user_venue_roles: [staff("org", "u1"), staff("org", "u2"), staff("other", "u3")],
    profiles: [{ id: "u1", telegram_id: "1" }, { id: "u2", telegram_id: "2" }, { id: "u3", telegram_id: "3" }],
  });
  assert.deepEqual(await run(t, null), { checked: 0 });
  assert.deepEqual(await run(t, fakeBot(member).bot, { accountId: "org", personId: "u2", force: true }), { checked: 1 });
  assert.deepEqual(memberships(t), ["u2:a:member"]);
});

test("one failing account does not stop the others, but an explicit account reports it", async () => {
  const two = () => tables({
    organization_telegram_settings: [{ account_id: "bad" }, { account_id: "org" }],
    telegram_chats: [chatRow("org", "a")],
  });
  const t = two();
  assert.deepEqual(await run(t, fakeBot(member).bot, {}, ["bad"]), { checked: 1 });
  await assert.rejects(run(two(), fakeBot(member).bot, { accountId: "bad" }, ["bad"]), /boom/);
});

test("the first network error records its pair and stops the run", async () => {
  const t = tables({ telegram_chats: [chatRow("org", "a"), chatRow("org", "b")] });
  const f = fakeBot(async () => { throw new Error("network"); });
  assert.deepEqual(await run(t, f.bot), { checked: 1 });
  assert.equal(f.calls.length, 1);
  assert.deepEqual(memberships(t), ["u1:a:unknown"]);
});

test("a thrown own-membership call records unknown and asks nothing more", async () => {
  const t = tables({ telegram_chats: [chatRow("org", "a"), chatRow("org", "b")] });
  const f = fakeBot(member, "administrator", true);
  assert.deepEqual(await run(t, f.bot), { checked: 1 });
  assert.equal(f.ownCalls(), 1);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(memberships(t), ["u1:a:unknown"]);
});

test("no new call starts once the deadline passes mid-run", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["Date"], now: NOW });
  const t = tables({ telegram_chats: ["a", "b", "c"].map((id) => chatRow("org", id)) });
  const f = fakeBot(async () => (ctx.mock.timers.tick(10_000), { ok: true, result: { status: "member" } }));
  assert.deepEqual(await run(t, f.bot, { deadline: NOW + 15_000 }), { checked: 2 });
  assert.equal(f.calls.length, 2);
  assert.equal(f.ownCalls(), 2);
});

test("the limit is shared by organizations, oldest first", async () => {
  const chats = (account: string, n: number) => Array.from({ length: n }, (_, i) => chatRow(account, `${account}${i}`));
  const rows = (account: string, person_id: string, n: number, days: number) =>
    Array.from({ length: n }, (_, i) => ({
      account_id: account, person_id, chat_id: `${account}${i}`, status: "member",
      checked_at: new Date(Date.now() - days * 24 * HOUR - i * 1000).toISOString(),
    }));
  const t = tables({
    organization_telegram_settings: [{ account_id: "x" }, { account_id: "y" }],
    telegram_chats: [...chats("x", 25), ...chats("y", 25)],
    user_venue_roles: [staff("x", "u1"), staff("y", "u2")],
    profiles: [{ id: "u1", telegram_id: "1" }, { id: "u2", telegram_id: "2" }],
    telegram_chat_memberships: [...rows("x", "u1", 25, 2), ...rows("y", "u2", 25, 3)],
  });
  const f = fakeBot(member);
  assert.deepEqual(await run(t, f.bot), { checked: CHECKS_PER_RUN });
  assert.equal(f.calls.filter((c) => c.startsWith("y")).length, 25);
  // из «x» — только пять самых давних
  assert.deepEqual(f.calls.filter((c) => c.startsWith("x")).map((c) => c.split(":")[0]).sort(), ["x20", "x21", "x22", "x23", "x24"]);
});

test("a confirmed removal marks only that person's row for the chat", async () => {
  const row = (person_id: string, chat_id: string) => ({ account_id: "org", person_id, chat_id, status: "member" });
  const t = tables({ telegram_chat_memberships: [row("u1", "a"), row("u1", "b"), row("u2", "a")] });
  await markRemovedFromChat(fakeDb(t), "org", "u1", "a", " 100 ");
  assert.deepEqual(memberships(t), ["u1:a:absent", "u1:b:member", "u2:a:member"]);
  assert.ok(t.telegram_chat_memberships[0].confirmed_at);
});

test("removing an old Telegram account says nothing about the current one", async () => {
  const t = tables({ telegram_chat_memberships: [{ account_id: "org", person_id: "u1", chat_id: "a", status: "member" }] });
  await markRemovedFromChat(fakeDb(t), "org", "u1", "a", "999");
  await markRemovedFromChat(fakeDb(t), "org", "u1", "a", null);
  assert.deepEqual(memberships(t), ["u1:a:member"]);
});

test("chatIds limits the run to those chats, in that order", async () => {
  const asked: string[] = [];
  const bot = {
    getOwnMembership: async () => ({ ok: true, result: { status: "administrator" } }),
    getChatMember: async (chatId: string) => (asked.push(chatId), { ok: true, result: { status: "member" } }),
  } as unknown as TelegramBot;
  const tables = {
    telegram_chats: [chat("a"), chat("b"), chat("c")].map((c) => ({ ...c, account_id: "acc" })),
    user_venue_roles: [{ user_id: "p1", role_id: "cook", status: "active", venues: { account_id: "acc" } }],
    profiles: [{ id: "p1", telegram_id: "100" }],
  };
  await runChatChecks(fakeDb(tables), async () => bot, { accountId: "acc", personId: "p1", force: true, chatIds: ["c", "a"], deadline: Date.now() + 5_000 });
  assert.deepEqual(asked, ["c", "a"]);
});

test("personIds limits the run to those people, before the limit is applied", async () => {
  const t = tables({
    user_venue_roles: [staff("org", "u1"), staff("org", "u2")],
    profiles: [{ id: "u1", telegram_id: "100" }, { id: "u2", telegram_id: "200" }],
  });
  const f = fakeBot(member);
  assert.deepEqual(await run(t, f.bot, { accountId: "org", personIds: ["u2"], force: true }), { checked: 1 });
  assert.deepEqual(f.calls, ["a:200"]);
});

test("a manager recheck takes expected pairs first and skips recently attempted ones", () => {
  const chats = [chat("other", { role_ids: ["bar"] }), chat("mine"), chat("mine-2")];
  const rows = [row("mine-2", "member", 11 * 60_000), row("mine", "member", 9 * 60_000)];
  const opts = { expectedFirst: true, skipAttemptedMs: 10 * 60_000 };
  assert.deepEqual(ids(dueChecks([person("p1")], chats, rows, NOW, 30, true, opts)), ["mine-2", "other"]);
  assert.deepEqual(ids(dueChecks([person("p1")], chats, rows, NOW, 1, true, opts)), ["mine-2"]);
});

test("repeated manager rechecks reach zero: nothing attempted is taken again", async () => {
  const chats = Array.from({ length: 35 }, (_, i) => ({ ...chatRow("org", `c${i}`), role_ids: i < 30 ? ["bar"] : [] }));
  const t = tables({ telegram_chats: chats });
  const f = fakeBot(member);
  const press = () => run(t, f.bot, { accountId: "org", force: true, expectedFirst: true, skipAttemptedMs: 10 * 60_000 });
  assert.deepEqual(await press(), { checked: CHECKS_PER_RUN });
  assert.deepEqual(f.calls.slice(0, 5).sort(), [30, 31, 32, 33, 34].map((i) => `c${i}:100`));
  assert.deepEqual(await press(), { checked: 5 });
  assert.deepEqual(await press(), { checked: 0 });
  assert.equal(new Set(f.calls).size, 35);
  assert.equal(f.calls.length, 35);
});

test("a fresh absent or unknown pair is asked again, after everything else; a fresh member is not", () => {
  const chats = [chat("absent"), chat("unknown"), chat("member"), chat("extra", { role_ids: ["bar"] })];
  const minute = 60_000;
  const rows = [row("absent", "absent", minute), row("unknown", "unknown", 2 * minute), row("member", "member", minute), row("extra", "absent", HOUR)];
  const opts = { expectedFirst: true, skipAttemptedMs: 10 * minute };
  assert.deepEqual(ids(dueChecks([person("p1")], chats, rows, NOW, 30, true, opts)), ["extra", "unknown", "absent"]);
  assert.deepEqual(ids(dueChecks([person("p1")], chats, rows, NOW, 1, true, opts)), ["extra"]);
});

test("Too Many Requests ends the pass like an outage", async () => {
  const limited = async () => ({ ok: false, description: "Too Many Requests: retry after 30" });
  const t = tables({ telegram_chats: [chatRow("org", "a"), chatRow("org", "b")] });
  const f = fakeBot(limited);
  assert.deepEqual(await run(t, f.bot), { checked: 1 });
  assert.equal(f.calls.length, 1);
  assert.deepEqual(memberships(t), ["u1:a:unknown"]);
  const own = fakeBot(member);
  (own.bot as { getOwnMembership: () => Promise<unknown> }).getOwnMembership = limited;
  assert.deepEqual(await run(tables(), own.bot), { checked: 1 });
  assert.equal(own.calls.length, 0);
});
