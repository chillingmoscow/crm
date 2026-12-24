import assert from "node:assert/strict";
import test from "node:test";
import type { LooseDb } from "../supabase/loose.ts";
import { blockRemovedPerson, recordBans } from "./blocks.ts";

type Row = Record<string, unknown>;
const chat = (chat_id: string, role_ids: string[], archived_at: string | null = null) =>
  ({ chat_id, title: chat_id, invite: true, role_ids, archived_at });

function fakeDb(telegram: string | null, saved: string[]) {
  const tables: Record<string, Row[]> = {
    profiles: [{ id: "u", telegram_id: telegram }],
    telegram_chats: [chat("team", []), chat("kitchen", ["cook"]), chat("bar", ["bar"]), chat("old", ["cook"], "2030-01-01"), chat("seen", ["bar"])],
    user_venue_roles: [{ user_id: "u", role_id: "cook" }],
    telegram_chat_memberships: [{ person_id: "u", chat_id: "seen", status: "member" }],
  };
  return {
    from(table: string) {
      const data = () => tables[table] ?? [];
      const q = {
        select: () => q, eq: () => q, is: () => q, in: () => q, order: () => q, range: () => q,
        maybeSingle: async () => ({ data: data()[0] ?? null, error: null }),
        upsert: (v: { chat_id: string }) => (saved.push(v.chat_id), q),
        then: (done: (v: unknown) => unknown) => Promise.resolve({ data: data(), error: null }).then(done),
      };
      return q;
    },
  } as unknown as LooseDb;
}

const run = async (telegram: string | null, removed: string) => {
  const saved: string[] = [];
  const blocked = await blockRemovedPerson(fakeDb(telegram, saved), "a", "u", removed);
  return { blocked, saved: saved.sort() };
};

test("запрет — на положенные (и архивные) и на чаты, где человека видели", async () => {
  assert.deepEqual(await run(" 100 ", "00100"), { blocked: true, saved: ["kitchen", "old", "seen", "team"] });
});

test("в карточке нет ID или он не числовой — запрет ставим", async () => {
  assert.equal((await run(null, "100")).blocked, true);
  assert.equal((await run("@anna", "100")).blocked, true);
});

test("убирают прежний аккаунт — запрета нет", async () => {
  assert.deepEqual(await run("100", "99"), { blocked: false, saved: [] });
});

test("бан прежнего аккаунта записывается за сотрудником", async () => {
  const saved: string[] = [];
  const bot = { getChatMember: async (c: string) => ({ ok: true, result: { status: c === "bar" ? "kicked" : "left" } }) };
  await recordBans(fakeDb("200", saved), bot, "a", "u", "100");
  assert.deepEqual(saved, ["bar"]);
});
