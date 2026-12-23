import assert from "node:assert/strict";
import test from "node:test";
import type { LooseDb } from "../supabase/loose.ts";
import { countToJoin, createCooldown, myChatLink, readMyChats } from "./mine-core.ts";

type Row = Record<string, unknown>;

function fakeDb(tables: Record<string, Row[]>) {
  return {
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

function fakeBot() {
  const calls: string[] = [];
  return {
    calls,
    bot: {
      unbanChatMember: async (c: string, id: number) => (calls.push(`unban ${c} ${id}`), { ok: true }),
      createChatInviteLink: async (c: string) => (calls.push(`create ${c}`), { ok: true, result: { invite_link: `https://t.me/+new-${c}` } }),
      revokeChatInviteLink: async (c: string, url: string) => (calls.push(`revoke ${c} ${url}`), { ok: true }),
    },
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

test("действующая ссылка из журнала используется повторно", async () => {
  const { bot, calls } = fakeBot();
  const url = await myChatLink(fakeDb(tables([invite("1", "kitchen", "https://t.me/+old")])), bot, ask);
  assert.equal(url, "https://t.me/+old");
  assert.deepEqual(calls, []);
});

test("ссылки нет — снимается блокировка, создаётся новая и пишется в журнал", async () => {
  const t = tables();
  const { bot, calls } = fakeBot();
  assert.equal(await myChatLink(fakeDb(t), bot, ask), "https://t.me/+new-kitchen");
  assert.deepEqual(calls, ["unban kitchen 100", "create kitchen"]);
  assert.equal(t.staff_telegram_actions[0].detail, "https://t.me/+new-kitchen");
});

test("«Получить новую» отзывает прежние ссылки только этого чата", async () => {
  const t = tables([invite("1", "kitchen", "https://t.me/+old"), invite("2", "team", "https://t.me/+team")]);
  const { bot, calls } = fakeBot();
  assert.equal(await myChatLink(fakeDb(t), bot, { ...ask, fresh: true }), "https://t.me/+new-kitchen");
  assert.deepEqual(calls, ["revoke kitchen https://t.me/+old", "unban kitchen 100", "create kitchen"]);
  assert.deepEqual(t.staff_telegram_actions.map((r) => r.detail), ["https://t.me/+team", "https://t.me/+new-kitchen"]);
});

test("чужой чат и человек без Telegram ссылку не получают", async () => {
  const { bot, calls } = fakeBot();
  await assert.rejects(myChatLink(fakeDb(tables()), bot, { ...ask, chatId: "bar" }), /нет среди ваших/);
  await assert.rejects(myChatLink(fakeDb(tables([], null)), bot, ask), /подключите Telegram/i);
  assert.deepEqual(calls, []);
});

test("повторная проверка — не чаще раза в 30 секунд на человека", () => {
  const wait = createCooldown(30_000);
  assert.equal(wait("u", 1_000), 0);
  assert.equal(wait("u", 11_000), 20);
  assert.equal(wait("other", 11_000), 0);
  assert.equal(wait("u", 31_000), 0);
});
