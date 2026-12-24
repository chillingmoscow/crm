import assert from "node:assert/strict";
import test from "node:test";
import type { LooseDb } from "../supabase/loose.ts";
import {
  countAbsentExpected, countToJoin, createCooldown, createLinkLimit, createQueue,
  myChatLink, readMyChats, recheckNote, recheckOrder, type MyChat,
} from "./mine-core.ts";

type Row = Record<string, unknown>;

function fakeDb(tables: Record<string, Row[]>, recorded: Row[] = []) {
  return {
    rpc: async (_fn: string, a: Row) => (recorded.push(a), { data: true, error: null }),
    from(table: string) {
      const filters: ((r: Row) => boolean)[] = [];
      let removing = false;
      const store = () => (tables[table] ??= []);
      const matched = () => store().filter((r) => filters.every((keep) => keep(r)));
      const result = () => {
        const data = matched();
        if (removing) tables[table] = store().filter((r) => !data.includes(r));
        return { data, error: null };
      };
      const q = {
        select: () => q,
        order: () => q,
        range: () => q,
        delete: () => ((removing = true), q),
        eq: (c: string, v: unknown) => (filters.push((r) => r[c] === undefined || r[c] === v), q),
        is: (c: string) => (filters.push((r) => r[c] == null), q),
        in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), q),
        maybeSingle: () => Promise.resolve({ data: matched()[0] ?? null, error: null }),
        upsert: (v: Row) => {
          const rows = store();
          const i = rows.findIndex((r) => r.event_key === v.event_key && r.chat_id === v.chat_id);
          if (i >= 0) rows[i] = { ...rows[i], ...v };
          else rows.push({ id: `n${rows.length}`, ...v });
          return q;
        },
        then: (done: (v: unknown) => unknown) => Promise.resolve(result()).then(done),
      };
      return q;
    },
  } as unknown as LooseDb;
}

const chat = (chat_id: string, role_ids: string[] = []) =>
  ({ chat_id, title: chat_id, invite: true, role_ids, archived_at: null, account_id: "a" });
const tables = (journal: Row[] = [], telegram: string | null = "100"): Record<string, Row[]> => ({
  user_venue_roles: [{ id: "m", user_id: "u", role_id: "cook", status: "active" }],
  profiles: [{ id: "u", telegram_id: telegram, first_name: "Анна", last_name: "Тестова" }],
  venues: [],
  payroll_employees: [],
  telegram_chats: [chat("team"), chat("kitchen", ["cook"]), chat("bar", ["bar"]), chat("news")],
  telegram_chat_memberships: [
    { account_id: "a", person_id: "u", chat_id: "team", status: "member" },
    { account_id: "a", person_id: "u", chat_id: "kitchen", status: "absent" },
    { account_id: "a", person_id: "u", chat_id: "bar", status: "absent" },
  ],
  staff_telegram_actions: journal,
});

function fakeBot(over: Record<string, unknown> = {}) {
  const calls: string[] = [];
  return {
    calls,
    bot: {
      getChatMember: async () => ({ ok: true, result: { status: "left" } }),
      unbanChatMember: async (c: string, id: number) => (calls.push(`unban ${c} ${id}`), { ok: true }),
      createChatInviteLink: async (c: string) => (calls.push(`create ${c}`), { ok: true, result: { invite_link: `https://t.me/+new-${c}` } }),
      revokeChatInviteLink: async (c: string, url: string) => (calls.push(`revoke ${c} ${url}`), { ok: true }),
      ...over,
    } as Parameters<typeof myChatLink>[1],
  };
}
const invite = (id: string, chat_id: string, detail: string) =>
  ({ id, account_id: "a", user_id: "u", kind: "invite", result: "invited", event_key: `hire:${id}`, chat_id, detail });
const ask = { accountId: "a", userId: "u", chatId: "kitchen", fresh: false };

test("свои чаты — только положенные по должности; без строки проверки статус null", async () => {
  const mine = await readMyChats(fakeDb(tables()), "a", "u");
  assert.equal(mine.telegramId, "100");
  assert.deepEqual(mine.chats.map((c) => [c.chatId, c.status]), [["kitchen", "absent"], ["news", null], ["team", "member"]]);
  assert.equal(countToJoin(mine.chats), 1);
});

test("«не проверить» и непроверенные в счёт не идут", () => {
  assert.equal(countToJoin([{ status: "unknown" }, { status: null }, { status: "member" }]), 0);
});

test("скрытый управляющим чат остаётся на странице, но «Вступите в чаты» о нём не напоминает", async () => {
  const count = (ignores: string[]) =>
    countAbsentExpected(fakeDb({ ...tables(), telegram_chat_ignores: ignores.map((chat_id) => ({ account_id: "a", person_id: "u", chat_id })) }), "a", "u");
  assert.deepEqual([await count([]), await count(["team"]), await count(["kitchen"]), await count(["*"])], [1, 1, 0, 0]);
  const hidden = { ...tables(), telegram_chat_ignores: [{ account_id: "a", person_id: "u", chat_id: "kitchen" }] };
  const page = await readMyChats(fakeDb(hidden), "a", "u");
  assert.deepEqual(page.chats.find((c) => c.chatId === "kitchen"), { chatId: "kitchen", title: "kitchen", status: "absent", confirmedAt: null, removed: false });
});

const NOW = Date.parse("2030-01-01T12:00:00Z");
const own = (agoMs: number) => ({
  ...invite("s", "kitchen", "https://t.me/+own"), event_key: "self:u:kitchen", created_at: new Date(NOW - agoMs).toISOString(),
});
const link = (t: Record<string, Row[]>, bot: Parameters<typeof myChatLink>[1], over: Partial<typeof ask> = {}, limit?: Parameters<typeof myChatLink>[3]) =>
  myChatLink(fakeDb(t), bot, { ...ask, ...over }, limit, NOW);

test("своя ссылка несколько минут открывается повторно, без запросов в Telegram", async () => {
  const { bot, calls } = fakeBot();
  assert.deepEqual(await link(tables([own(60_000)]), bot), { url: "https://t.me/+own", member: false });
  assert.deepEqual(calls, []);
});

test("из нескольких своих ссылок открывается самая новая", async () => {
  const newer = { ...own(30_000), id: "n", event_key: "self:u:kitchen:2", detail: "https://t.me/+newer" };
  const { bot } = fakeBot();
  assert.equal((await link(tables([own(4 * 60_000), newer]), bot)).url, "https://t.me/+newer");
});

test("старая своя или чужая ссылка не переиспользуется: отзыв и новая, бан не снимается", async () => {
  const t = tables([own(6 * 60_000), invite("1", "kitchen", "https://t.me/+hire"), invite("2", "team", "https://t.me/+team")]);
  const { bot, calls } = fakeBot();
  assert.equal((await link(t, bot)).url, "https://t.me/+new-kitchen");
  assert.deepEqual(calls, ["revoke kitchen https://t.me/+own", "revoke kitchen https://t.me/+hire", "create kitchen"]);
  assert.deepEqual(t.staff_telegram_actions.map((r) => r.detail), ["https://t.me/+team", "https://t.me/+new-kitchen"]);
});

test("отзыв не подтверждён — новую ссылку не выдаём, строка остаётся", async () => {
  const t = tables([invite("1", "kitchen", "https://t.me/+hire")]);
  const { bot, calls } = fakeBot({ revokeChatInviteLink: async () => { throw new Error("нет связи"); } });
  await assert.rejects(link(t, bot, { fresh: true }), /прежнюю ссылку/);
  assert.deepEqual(calls, []);
  assert.equal(t.staff_telegram_actions.length, 1);
});

test("уже в чате: по записи или по ответу Telegram ссылка не выдаётся", async () => {
  const stored = tables();
  stored.telegram_chat_memberships[1].status = "member";
  const first = fakeBot();
  assert.deepEqual(await link(stored, first.bot), { url: null, member: true });
  const recorded: Row[] = [];
  const second = fakeBot({ getChatMember: async () => ({ ok: true, result: { status: "member" } }) });
  assert.deepEqual(await myChatLink(fakeDb(tables(), recorded), second.bot, ask), { url: null, member: true });
  assert.deepEqual([first.calls, second.calls], [[], []]);
  assert.equal(recorded[0].p_status, "member");
});

test("Telegram не ответил, в чате ли человек, — ссылку всё равно даём", async () => {
  const { bot } = fakeBot({ getChatMember: async () => { throw new Error("нет связи"); } });
  assert.equal((await link(tables(), bot)).url, "https://t.me/+new-kitchen");
});

test("текст Telegram по-английски человеку не показывается", async () => {
  const { bot } = fakeBot({ createChatInviteLink: async () => ({ ok: false, description: "Bad Request: not enough rights" }) });
  await assert.rejects(link(tables(), bot), (e: Error) => /Telegram не дал ссылку/.test(e.message) && !/rights/.test(e.message));
});

test("пока выдавали ссылку, сменился Telegram — ссылка отзывается", async () => {
  const t = tables();
  const { bot, calls } = fakeBot({
    createChatInviteLink: async () => {
      t.profiles[0].telegram_id = "200";
      return { ok: true, result: { invite_link: "https://t.me/+late" } };
    },
  });
  await assert.rejects(link(t, bot), /изменились/);
  assert.ok(calls.includes("revoke kitchen https://t.me/+late"));
  assert.equal(t.staff_telegram_actions.length, 0);
});

test("лимит не даёт выдать ссылку и ничего не отзывает", async () => {
  const { bot, calls } = fakeBot();
  await assert.rejects(link(tables([invite("1", "kitchen", "https://t.me/+hire")]), bot, { fresh: true }, { take: () => 40, release: () => assert.fail("нечего возвращать") }), /через 40 с/);
  assert.deepEqual(calls, []);
});

test("чужой чат и человек без Telegram ссылку не получают", async () => {
  const { bot, calls } = fakeBot();
  await assert.rejects(link(tables(), bot, { chatId: "bar" }), /нет среди ваших/);
  await assert.rejects(link(tables([], null), bot), /подключите Telegram/i);
  assert.deepEqual(calls, []);
});

test("на главной считаем только «не состоит» среди положенных", async () => {
  assert.equal(await countAbsentExpected(fakeDb(tables()), "a", "u"), 1);
  const none = tables();
  none.telegram_chat_memberships = [];
  delete none.profiles; // без строк «не состоит» остальное не читается
  assert.equal(await countAbsentExpected(fakeDb(none), "a", "u"), 0);
});

test("после «Проверить» называем чаты без определённого ответа; не вступившие идут первыми", () => {
  const c = (chatId: string, status: MyChat["status"], confirmedAt: string | null): MyChat => ({ chatId, title: chatId, status, confirmedAt });
  const before = [c("a", "member", "1"), c("b", "absent", "1")];
  assert.equal(recheckNote(before, [c("a", "member", "2"), c("b", "absent", "2")]), null);
  assert.match(recheckNote(before, [c("a", "member", "2"), c("b", "absent", "1")])!, /^Не удалось проверить: b\./);
  assert.match(recheckNote(before, [c("n", null, null)])!, /: n\./);
  assert.deepEqual(recheckOrder(before), ["b", "a"]);
});

test("пауза на проверку снимается после сбоя", () => {
  const limit = createCooldown(30_000);
  assert.equal(limit.take("u", 1_000), 0);
  assert.equal(limit.take("u", 11_000), 20);
  limit.release("u");
  assert.equal(limit.take("u", 11_000), 0);
});

test("ссылки: пауза на чат и потолок в час на человека", () => {
  const limit = createLinkLimit(60_000, 2);
  assert.equal(limit.take("u", "a", 0), 0);
  assert.equal(limit.take("u", "a", 1_000), 59);
  assert.equal(limit.take("u", "b", 1_000), 0);
  assert.equal(limit.take("u", "c", 2_000), 3598);
  assert.equal(limit.take("other", "a", 2_000), 0);
  assert.equal(limit.take("u", "c", 3_600_000), 0);
});

test("ссылку не получили — попытка возвращается; получили — пауза действует", async () => {
  const limit = createLinkLimit(60_000, 1);
  const broken = fakeBot({ createChatInviteLink: async () => ({ ok: false, description: "x" }) });
  await assert.rejects(link(tables(), broken.bot, {}, limit), /не дал ссылку/);
  const t = tables();
  assert.ok((await link(t, fakeBot().bot, {}, limit)).url);
  await assert.rejects(link(t, fakeBot().bot, { fresh: true }, limit), /Повторите через/);
});

test("отказ в отзыве насовсем не запирает: новая ссылка выдаётся, прежняя остаётся в журнале", async () => {
  const t = tables([own(6 * 60_000)]);
  const { bot } = fakeBot({ revokeChatInviteLink: async () => ({ ok: false, description: "Bad Request: not enough rights" }) });
  assert.equal((await link(t, bot)).url, "https://t.me/+new-kitchen");
  assert.deepEqual(t.staff_telegram_actions.map((r) => r.detail), ["https://t.me/+own", "https://t.me/+new-kitchen"]);
});

test("очередь по ключу: следующая задача ждёт прежнюю, сбой не ломает очередь", async () => {
  const queue = createQueue();
  const log: string[] = [];
  const first = queue("k", async () => { await new Promise((r) => setTimeout(r, 5)); log.push("1"); throw new Error("x"); });
  const second = queue("k", async () => void log.push("2"));
  await assert.rejects(first);
  await second;
  assert.deepEqual(log, ["1", "2"]);
});

test("убранный управляющим не видит кнопки, не считается и ссылку не получает", async () => {
  const t = tables([own(60_000)]);
  t.telegram_chat_blocks = [{ account_id: "a", person_id: "u", chat_id: "kitchen" }];
  const mine = await readMyChats(fakeDb(t), "a", "u");
  assert.deepEqual(mine.chats.filter((c) => c.removed).map((c) => c.chatId), ["kitchen"]);
  assert.equal(countToJoin(mine.chats), 0);
  const { bot, calls } = fakeBot();
  await assert.rejects(link(t, bot), /убрали/);
  await assert.rejects(link(t, bot, { fresh: true }), /убрали/);
  assert.deepEqual(calls, []);
});

test("убрали, пока выдавали ссылку, — она отзывается", async () => {
  const t = tables();
  const { bot, calls } = fakeBot({
    createChatInviteLink: async () => {
      t.telegram_chat_blocks = [{ account_id: "a", person_id: "u", chat_id: "kitchen" }];
      return { ok: true, result: { invite_link: "https://t.me/+late" } };
    },
  });
  await assert.rejects(link(t, bot), /изменились/);
  assert.ok(calls.includes("revoke kitchen https://t.me/+late"));
});

test("бан, поставленный в самом Telegram, сам сотрудник не снимает", async () => {
  const { bot, calls } = fakeBot({ getChatMember: async () => ({ ok: true, result: { status: "kicked" } }) });
  const t = tables();
  await assert.rejects(link(t, bot), /убрали/);
  assert.deepEqual(calls, []);
  assert.deepEqual(t.telegram_chat_blocks.map((r) => r.chat_id), ["kitchen"]);
});
