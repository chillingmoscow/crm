import assert from "node:assert/strict";
import test from "node:test";
import { NOT_UNBANNED, PROTECTED_MEMBER } from "../people/termination-telegram.ts";
import type { LooseDb } from "../supabase/loose.ts";
import { LINK_STILL_WORKS, removeFromOneChat, STILL_BANNED, type RemovalAudit } from "./remove-from-chat.ts";

type Row = Record<string, unknown>;
const NOW = Date.parse("2030-01-01T12:00:00Z");
const ids = { accountId: "a", userId: "u", chatId: "-1" };

function setup(opts: {
  status?: string;
  banError?: string;
  unbanFails?: boolean;
  revoke?: "ok" | "timeout";
  block?: string;
  journal?: Row[];
} = {}) {
  const log: string[] = [];
  const audits: Parameters<RemovalAudit>[0][] = [];
  const tables: Record<string, Row[]> = {
    user_venue_roles: [{ id: "m", user_id: "u", "venues.account_id": "a" }],
    telegram_chats: [{ account_id: "a", chat_id: "-1", title: "Бар", archived_at: null }],
    profiles: [{ id: "u", telegram_id: "100" }],
    telegram_chat_blocks: opts.block ? [{ account_id: "a", person_id: "u", chat_id: "-1", created_at: opts.block }] : [],
    staff_telegram_actions: [
      { id: "i", account_id: "a", user_id: "u", chat_id: "-1", kind: "invite", result: "invited", detail: "https://t.me/+x" },
      ...(opts.journal ?? []),
    ],
  };
  const db = {
    from(table: string) {
      const filters: ((r: Row) => boolean)[] = [];
      let op: "read" | "delete" = "read";
      const found = () => (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      const run = () => {
        const data = found();
        if (op === "delete") {
          log.push(`delete:${table}`);
          tables[table] = tables[table].filter((r) => !data.includes(r));
        }
        return { data, error: null };
      };
      const q = {
        select: () => q, order: () => q, limit: () => q,
        eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), q),
        is: (k: string, v: unknown) => (filters.push((r) => (r[k] ?? null) === v), q),
        in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), q),
        lte: (k: string, v: string) => (filters.push((r) => String(r[k]) <= v), q),
        maybeSingle: async () => ({ data: found()[0] ?? null, error: null }),
        upsert: (value: Row) => {
          if (table === "telegram_chat_blocks") {
            log.push("block");
            tables[table] = [...tables[table].filter((r) => r.chat_id !== value.chat_id), value];
          } else tables[table].push(value);
          return q;
        },
        delete: () => ((op = "delete"), q),
        then: (done: (v: unknown) => unknown) => Promise.resolve(run()).then(done),
      };
      return q;
    },
    rpc: async () => ({ data: null, error: null }),
  } as unknown as LooseDb;
  let status = opts.status ?? "member";
  const bot = {
    revokeChatInviteLink: async () => {
      log.push("revoke");
      if (opts.revoke === "timeout") throw new Error("timeout");
      return { ok: true };
    },
    getChatMember: async () => ({ ok: true, result: { status } }),
    banChatMember: async () => {
      log.push("ban");
      if (opts.banError) return { ok: false, description: opts.banError };
      status = "kicked";
      return { ok: true };
    },
    unbanChatMember: async () => {
      log.push("unban");
      if (opts.unbanFails) return { ok: false, description: "Too Many Requests" };
      status = "left";
      return { ok: true };
    },
  };
  const run = () => removeFromOneChat(db, bot as never, ids, async (e) => void audits.push(e), NOW);
  const blocks = () => tables.telegram_chat_blocks.map((r) => r.created_at);
  return { run, log, audits, blocks };
}

test("порядок: запрет, отзыв ссылок, исключение", async () => {
  const s = setup();
  assert.deepEqual(await s.run(), { linksLeft: 0 });
  assert.deepEqual(s.log.filter((l) => !l.startsWith("delete:")), ["block", "revoke", "ban", "unban"]);
  assert.equal(s.blocks().length, 1);
  assert.equal(s.audits[0].details.chat, "Бар");
});

test("администратор остаётся: снимается только свой запрет", async () => {
  const s = setup({ status: "administrator", banError: "Bad Request: user is an administrator of the chat" });
  await assert.rejects(s.run, { message: PROTECTED_MEMBER });
  assert.deepEqual(s.blocks(), []);
  assert.equal(s.audits.length, 0);
});

test("запрет, стоявший до нажатия, остаётся прежним", async () => {
  const s = setup({ status: "creator", banError: "Bad Request: can't remove chat owner", block: "1970-01-01T00:00:00.000Z" });
  await assert.rejects(s.run, { message: PROTECTED_MEMBER });
  assert.deepEqual(s.blocks(), ["1970-01-01T00:00:00.000Z"]);
});

test("USER_ADMIN_INVALID: администратором считаем только подтверждённого", async () => {
  const admin = setup({ status: "administrator", banError: "Bad Request: USER_ADMIN_INVALID" });
  await assert.rejects(admin.run, { message: PROTECTED_MEMBER });
  assert.deepEqual(admin.blocks(), []);
  const plain = setup({ banError: "Bad Request: USER_ADMIN_INVALID" });
  await assert.rejects(plain.run, { message: "Telegram не убрал участника" });
  assert.equal(plain.blocks().length, 1);
});

test("прочая ошибка оставляет запрет", async () => {
  const s = setup({ banError: "Bad Request: not enough rights" });
  await assert.rejects(s.run, { message: "Telegram не убрал участника" });
  assert.equal(s.blocks().length, 1);
});

test("отзыв ссылки не подтверждён: человек убран, а про ссылку сказано", async () => {
  const s = setup({ revoke: "timeout" });
  await assert.rejects(s.run, { message: `Из чата убран. ${LINK_STILL_WORKS}` });
  assert.equal(s.audits.at(-1)?.actionCode, "staff.chats.removed");
});

test("не разблокирован: событие в журнале и понятный текст", async () => {
  const s = setup({ unbanFails: true });
  await assert.rejects(s.run, { message: STILL_BANNED });
  assert.equal(s.audits[0].details.still_banned, true);
  assert.equal(s.blocks().length, 1);
});

test("повтор после неснятой блокировки доделывает разбан, даже после неудачной попытки", async () => {
  const row = { account_id: "a", user_id: "u", chat_id: "-1", kind: "remove" };
  const s = setup({
    status: "kicked",
    journal: [{ ...row, result: "error", detail: "fetch failed" }, { ...row, result: "error", detail: NOT_UNBANNED }],
  });
  await s.run();
  assert.ok(s.log.includes("unban"));
  assert.ok(!s.log.includes("ban"));
});
