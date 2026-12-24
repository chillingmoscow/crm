import test from "node:test";
import assert from "node:assert/strict";
import { runChatInvites } from "./chat-invites-core.ts";

type Row = Record<string, unknown>;
// Minimal fake of the loose query builder: tables are arrays, filters are eq/is.
function fakeDb(tables: Record<string, Row[]>) {
  const from = (t: string) => {
    let rows = tables[t] ?? (tables[t] = []);
    let deleting = false;
    const q: Record<string, unknown> = {
      select: () => q,
      order: () => q,
      // Удаляются только снятый запрет и отозванная ссылка.
      delete: () => { if (t !== "telegram_chat_blocks" && t !== "staff_telegram_actions") throw new Error(`удаление из ${t}`); deleting = true; return q; },
      eq: (c: string, v: unknown) => { rows = rows.filter(r => r[c] === v); return q; },
      in: (c: string, v: unknown[]) => { rows = rows.filter(r => v.includes(r[c])); return q; },
      is: (c: string, v: unknown) => { rows = rows.filter(r => (r[c] ?? null) === v); return q; },
      lte: (c: string, v: string) => { rows = rows.filter(r => Date.parse(String(r[c])) <= Date.parse(v)); return q; },
      maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
      upsert: (v: Row) => {
        const store = tables[t];
        const i = store.findIndex(r => r.account_id === v.account_id && r.event_key === v.event_key && r.chat_id === v.chat_id);
        if (i >= 0) store[i] = { ...store[i], ...v }; else store.push(v);
        return q;
      },
      then: (res: (v: unknown) => unknown) => {
        if (deleting) tables[t] = tables[t].filter(r => !rows.includes(r));
        return res({ data: rows, error: null });
      },
    };
    return q;
  };
  const rpc = (name: string, args: Row) => { (tables[`rpc:${name}`] ??= []).push(args); return Promise.resolve({ data: true, error: null }); };
  return { from, rpc } as never;
}
const chat = (id: string, title: string) => ({ chat_id: id, title, invite: true, role_ids: [], archived_at: null, account_id: "a" });
function fakeBot(failIds: string[] = []) {
  const calls = { links: [] as string[], messages: [] as { text: string; buttons?: unknown }[] };
  const bot = {
    reportsChatId: "r", invitesChatId: "inv",
    createChatInviteLink: async (id: string) => {
      calls.links.push(id);
      return failIds.includes(id) ? { ok: false, description: "no rights" } : { ok: true, result: { invite_link: `https://t.me/+${id}` } };
    },
    sendMessage: async (_c: string, text: string, buttons?: unknown) => { calls.messages.push({ text, buttons }); return { ok: true }; },
  };
  return { bot: bot as never, calls };
}
const args = { accountId: "a", userId: "u", roleId: null, name: "Иван", eventKey: "hire:1", allowPartial: false, authorizedAt: "2030-01-02T00:00:00Z" };

test("retry reuses a link already journaled for the event", async () => {
  const tables = { telegram_chats: [chat("c1", "Один"), chat("c2", "Два")], staff_telegram_actions: [
    { account_id: "a", event_key: "hire:1", chat_id: "c1", result: "invited", detail: "https://t.me/+old" }] };
  const { bot, calls } = fakeBot();
  await runChatInvites(fakeDb(tables), bot, args);
  assert.deepEqual(calls.links, ["c2"]);
  assert.equal(calls.messages.length, 1);
  assert.deepEqual(calls.messages[0].buttons, [[{ text: "Один", url: "https://t.me/+old" }], [{ text: "Два", url: "https://t.me/+c2" }]]);
});

test("marker short-circuits: nothing created, nothing sent", async () => {
  const tables = { telegram_chats: [chat("c1", "Один")], staff_telegram_actions: [
    { account_id: "a", event_key: "hire:1", chat_id: "*message*", result: "invited", detail: null }] };
  const { bot, calls } = fakeBot();
  await runChatInvites(fakeDb(tables), bot, args);
  assert.equal(calls.links.length, 0);
  assert.equal(calls.messages.length, 0);
});

test("failure throws before allowPartial and sends nothing; marker is written after a send", async () => {
  const tables = { telegram_chats: [chat("c1", "Один"), chat("c2", "Два")], staff_telegram_actions: [] as Row[] };
  const { bot, calls } = fakeBot(["c2"]);
  await assert.rejects(runChatInvites(fakeDb(tables), bot, args), /Не удалось создать приглашения/);
  assert.equal(calls.messages.length, 0);
  assert.ok(!tables.staff_telegram_actions.some(r => r.chat_id === "*message*"));
});

test("allowPartial sends the successful links plus the failed list, then writes the marker", async () => {
  const tables = { telegram_chats: [chat("c1", "Один"), chat("c2", "Два")], staff_telegram_actions: [] as Row[] };
  const { bot, calls } = fakeBot(["c2"]);
  await runChatInvites(fakeDb(tables), bot, { ...args, allowPartial: true });
  assert.equal(calls.messages.length, 1);
  assert.match(calls.messages[0].text, /Не удалось создать приглашение: Два/);
  assert.deepEqual(calls.messages[0].buttons, [[{ text: "Один", url: "https://t.me/+c1" }]]);
  assert.ok(tables.staff_telegram_actions.some(r => r.chat_id === "*message*" && r.result === "invited"));
});

function unbanBot(unbanFail: string[] = []) {
  const { bot, calls } = fakeBot();
  const order: string[] = [];
  const b = bot as unknown as Record<string, unknown>;
  const create = b.createChatInviteLink as (id: string) => Promise<unknown>;
  b.createChatInviteLink = async (id: string) => { order.push(`link:${id}`); return create(id); };
  b.unbanChatMember = async (id: string, userId: number) => {
    order.push(`unban:${id}:${userId}`);
    return unbanFail.includes(id) ? { ok: false, description: "not enough rights" } : { ok: true, result: true };
  };
  return { bot, calls, order };
}

test("with a Telegram ID the ban is lifted in each chat before its link is created", async () => {
  const tables = { telegram_chats: [chat("c1", "Один"), chat("c2", "Два")], staff_telegram_actions: [] as Row[],
    profiles: [{ id: "u", telegram_id: " 12345 " }] };
  const { bot, calls, order } = unbanBot();
  await runChatInvites(fakeDb(tables), bot, args);
  assert.deepEqual(order, ["unban:c1:12345", "link:c1", "unban:c2:12345", "link:c2"]);
  assert.equal(calls.messages.length, 1);
  assert.doesNotMatch(calls.messages[0].text, /Telegram ID в карточке не указан/);
});

test("a ban that was not lifted counts as a failed chat: no link, the job retries", async () => {
  const tables = { telegram_chats: [chat("c1", "Один"), chat("c2", "Два")], staff_telegram_actions: [] as Row[],
    profiles: [{ id: "u", telegram_id: "12345" }] };
  const { bot, calls, order } = unbanBot(["c2"]);
  await assert.rejects(runChatInvites(fakeDb(tables), bot, args), /Два: Не удалось снять блокировку/);
  assert.ok(!order.includes("link:c2"));
  assert.equal(calls.messages.length, 0);
});

test("without a Telegram ID nothing is unbanned and the message explains the expired-link case", async () => {
  const tables = { telegram_chats: [chat("c1", "Один")], staff_telegram_actions: [] as Row[],
    profiles: [{ id: "u", telegram_id: null }] };
  const { bot, calls, order } = unbanBot();
  await runChatInvites(fakeDb(tables), bot, args);
  assert.deepEqual(order, ["link:c1"]);
  assert.match(calls.messages[0].text, /Telegram ID в карточке не указан/);
});

test("приглашение снимает запрет только в тех чатах, где ссылка выдана", async () => {
  const block = (chat_id: string) => ({ account_id: "a", person_id: "u", chat_id, created_at: "2030-01-01T00:00:00Z" });
  const tables = { telegram_chats: [chat("c1", "Один"), chat("c2", "Два")], staff_telegram_actions: [] as Row[],
    telegram_chat_blocks: [block("c1"), block("c2")] as Row[] };
  await runChatInvites(fakeDb(tables), fakeBot(["c2"]).bot, { ...args, allowPartial: true });
  assert.deepEqual(tables.telegram_chat_blocks.map(r => r.chat_id), ["c2"]);
});

test("запрет новее приглашения: ссылки нет, бан не снимается, в сообщении названо", async () => {
  const tables = { telegram_chats: [chat("c1", "Один"), chat("c2", "Два")], staff_telegram_actions: [] as Row[],
    telegram_chat_blocks: [{ account_id: "a", person_id: "u", chat_id: "c1", created_at: "2030-01-03T00:00:00Z" }] as Row[] };
  const { bot, calls } = fakeBot();
  await runChatInvites(fakeDb(tables), bot, args);
  assert.deepEqual(calls.links, ["c2"]);
  assert.equal(tables.telegram_chat_blocks.length, 1);
  assert.match(calls.messages[0].text, /Не приглашён.*Один/);
});

test("бан, замеченный проверкой, приглашению не мешает", async () => {
  const tables = { telegram_chats: [chat("c1", "Один")], staff_telegram_actions: [] as Row[],
    telegram_chat_blocks: [{ account_id: "a", person_id: "u", chat_id: "c1", created_at: "1970-01-01T00:00:00.000Z" }] as Row[] };
  const { bot, calls } = fakeBot();
  await runChatInvites(fakeDb(tables), bot, args);
  assert.deepEqual(calls.links, ["c1"]);
  assert.equal(tables.telegram_chat_blocks.length, 0);
});

type Answer = { ok: boolean; result?: { status: string }; description?: string } | Error;
/** Бот, который ещё и отвечает, состоит ли человек в чате; нет в списке — «не состоит». */
function memberBot(answers: Record<string, Answer>) {
  const base = unbanBot();
  (base.bot as unknown as Record<string, unknown>).getChatMember = async (id: string) => {
    const answer = answers[id] ?? { ok: true, result: { status: "left" } };
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return base;
}
const member = { ok: true, result: { status: "member" } };
const withId = [{ id: "u", telegram_id: "12345" }];

test("приглашение в один чат не трогает остальные", async () => {
  const block = (chat_id: string) => ({ account_id: "a", person_id: "u", chat_id, created_at: "2030-01-01T00:00:00Z" });
  const tables = { telegram_chats: [chat("c1", "Один"), chat("c2", "Два")], staff_telegram_actions: [] as Row[], profiles: withId,
    telegram_chat_blocks: [block("c1"), block("c2")] as Row[] };
  const { bot, calls, order } = memberBot({});
  await runChatInvites(fakeDb(tables), bot, { ...args, chatIds: ["c2"] });
  assert.deepEqual(order, ["unban:c2:12345", "link:c2"]);
  assert.deepEqual(tables.telegram_chat_blocks.map(r => r.chat_id), ["c1"]);
  assert.deepEqual(calls.messages[0].buttons, [[{ text: "Два", url: "https://t.me/+c2" }]]);
});

test("один чат может быть положен по другой должности, но без приглашений или архивный — нет", async () => {
  const other = { ...chat("c1", "Один"), role_ids: ["another-role"] };
  const tables = { telegram_chats: [other, { ...chat("c2", "Два"), invite: false }, { ...chat("c3", "Три"), archived_at: "2030-01-01T00:00:00Z" }],
    staff_telegram_actions: [] as Row[], profiles: withId };
  const { bot, calls } = memberBot({});
  await runChatInvites(fakeDb(tables), bot, { ...args, chatIds: ["c1", "c2", "c3"] });
  assert.deepEqual(calls.links, ["c1"]);
  assert.match(calls.messages[0].text, /чат в архиве или приглашения в него выключены: Два, Три/);
});

test("где человек уже состоит, ссылки нет, а запрет снимается", async () => {
  const tables: Record<string, Row[]> = { telegram_chats: [chat("c1", "Один"), chat("c2", "Два")], staff_telegram_actions: [], profiles: withId,
    telegram_chat_blocks: [{ account_id: "a", person_id: "u", chat_id: "c1", created_at: "2030-01-01T00:00:00Z" }] };
  const { bot, calls, order } = memberBot({ c1: member });
  await runChatInvites(fakeDb(tables), bot, args);
  assert.deepEqual(order, ["unban:c2:12345", "link:c2"]);
  assert.equal(tables.telegram_chat_blocks.length, 0);
  assert.match(calls.messages[0].text, /Уже состоит: Один/);
  assert.deepEqual(calls.messages[0].buttons, [[{ text: "Два", url: "https://t.me/+c2" }]]);
  // Определённый ответ сразу виден в карточке.
  assert.deepEqual(tables["rpc:telegram_chat_membership_record"], [
    { p_account: "a", p_person: "u", p_chat: "c1", p_status: "member", p_telegram_id: "12345" }]);
});

test("нет ответа — ссылка готовится", async () => {
  const tables = { telegram_chats: [chat("c1", "Один"), chat("c2", "Два"), chat("c3", "Три")], staff_telegram_actions: [] as Row[], profiles: withId };
  const { bot, calls } = memberBot({
    c1: new Error("timeout"), c2: { ok: false, description: "Too Many Requests" }, c3: { ok: true, result: { status: "restricted" } } });
  await runChatInvites(fakeDb(tables), bot, args);
  assert.deepEqual(calls.links, ["c1", "c2", "c3"]);
});

test("везде состоит — одно короткое сообщение без кнопок, повтор его не шлёт", async () => {
  const tables = { telegram_chats: [chat("c1", "Один"), chat("c2", "Два")], staff_telegram_actions: [] as Row[], profiles: withId };
  const { bot, calls } = memberBot({ c1: member, c2: member });
  await runChatInvites(fakeDb(tables), bot, args);
  await runChatInvites(fakeDb(tables), bot, args);
  assert.equal(calls.links.length, 0);
  assert.equal(calls.messages.length, 1);
  assert.equal(calls.messages[0].buttons, undefined);
  assert.match(calls.messages[0].text, /уже состоит/);
});

test("состоит, но убран позже приглашения: запрет остаётся", async () => {
  const tables = { telegram_chats: [chat("c1", "Один")], staff_telegram_actions: [] as Row[], profiles: withId,
    telegram_chat_blocks: [{ account_id: "a", person_id: "u", chat_id: "c1", created_at: "2030-01-03T00:00:00Z" }] as Row[] };
  const { bot, calls } = memberBot({ c1: member });
  await runChatInvites(fakeDb(tables), bot, args);
  assert.equal(tables.telegram_chat_blocks.length, 1);
  assert.match(calls.messages[0].text, /Не приглашён.*Один/);
});

test("вступил после прошлой попытки: её неиспользованная ссылка отзывается, чужие чаты не трогаем", async () => {
  const issued = (id: string, chat_id: string, event_key = "hire:1") =>
    ({ id, account_id: "a", user_id: "u", kind: "invite", event_key, chat_id, result: "invited", detail: `https://t.me/+${id}` });
  const tables: Record<string, Row[]> = { telegram_chats: [chat("c1", "Один"), chat("c2", "Два")], profiles: withId,
    staff_telegram_actions: [issued("old1", "c1"), issued("old2", "c2")] };
  const { bot, calls } = memberBot({ c1: member });
  const revoked: string[] = [];
  (bot as unknown as Record<string, unknown>).revokeChatInviteLink = async (_c: string, link: string) => { revoked.push(link); return { ok: true }; };
  await runChatInvites(fakeDb(tables), bot, args);
  assert.deepEqual(revoked, ["https://t.me/+old1"]);
  assert.deepEqual(tables.staff_telegram_actions.map(r => r.chat_id), ["c2", "*message*"]);
  assert.deepEqual(calls.messages[0].buttons, [[{ text: "Два", url: "https://t.me/+old2" }]]);
});
