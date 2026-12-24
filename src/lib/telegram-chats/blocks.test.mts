import assert from "node:assert/strict";
import test from "node:test";
import type { LooseDb } from "../supabase/loose.ts";
import { blockRemovedPerson } from "./blocks.ts";

function fakeDb(saved: string[]) {
  return {
    from(table: string) {
      const data = table === "profiles" ? { telegram_id: " 100 " } : [{ chat_id: "team" }, { chat_id: "news" }];
      const q = {
        select: () => q, eq: () => q, is: () => q,
        maybeSingle: async () => ({ data, error: null }),
        upsert: (v: { chat_id: string }) => (saved.push(v.chat_id), q),
        then: (done: (v: unknown) => unknown) => Promise.resolve({ data, error: null }).then(done),
      };
      return q;
    },
  } as unknown as LooseDb;
}

test("убирают нынешний Telegram — запрет на все чаты, прежний аккаунт — без запрета", async () => {
  const current: string[] = [], old: string[] = [];
  await blockRemovedPerson(fakeDb(current), "a", "u", "100");
  await blockRemovedPerson(fakeDb(old), "a", "u", "99");
  assert.deepEqual([current, old], [["team", "news"], []]);
});
