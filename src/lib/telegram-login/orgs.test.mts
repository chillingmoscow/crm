import assert from "node:assert/strict";
import test from "node:test";

import type { LooseDb } from "../supabase/loose.ts";
import { needsTelegram } from "./gate.ts";
import { readTelegramOrgs } from "./orgs.ts";

type Answer = { data?: unknown; error?: { message: string } };
/** Таблица → ответ; `in` настроек запоминаем. */
function fakeDb(answers: Record<string, Answer>) {
  const asked: unknown[][] = [];
  const from = (table: string) => {
    const query: Record<string, unknown> = {
      then: (resolve: (r: unknown) => void) => resolve({ data: null, error: null, ...answers[table] }),
    };
    for (const m of ["select", "eq", "is", "order"]) query[m] = () => query;
    query.in = (_: string, ids: unknown[]) => (asked.push(ids), query);
    return query;
  };
  return { db: { from } as unknown as LooseDb, asked };
}
const row = { account_id: "a", secret: {}, login_client_id: "1", require_telegram: true };

test("владелец без должности входит в организации, и заслон на него действует", async () => {
  const { db, asked } = fakeDb({
    accounts: { data: [{ id: "a" }] },
    user_venue_roles: { data: [] },
    organization_telegram_settings: { data: [row] },
  });
  const { accountIds, orgs } = await readTelegramOrgs(db, "me");
  assert.deepEqual(accountIds, ["a"]);
  assert.deepEqual(asked, [["a"]]);
  assert.equal(orgs[0].owned, true);
  assert.equal(needsTelegram({ telegramId: null, orgs, station: false, impersonating: false }), true);
});

test("своя и чужая организации — без повторов, владение отмечено", async () => {
  const { db } = fakeDb({
    accounts: { data: [{ id: "a" }] },
    user_venue_roles: { data: [{ venues: { account_id: "a" } }, { venues: { account_id: "b" } }] },
    organization_telegram_settings: { data: [row, { ...row, account_id: "b", secret: null }] },
  });
  const { accountIds, orgs } = await readTelegramOrgs(db, "me");
  assert.deepEqual(accountIds, ["a", "b"]);
  assert.deepEqual(orgs.map((o) => [o.accountId, o.owned, o.hasBot]), [["a", true, true], ["b", false, false]]);
});

test("нет организаций — настройки не читаем; сбой любого чтения — исключение", async () => {
  const empty = fakeDb({});
  assert.deepEqual(await readTelegramOrgs(empty.db, "me"), { accountIds: [], orgs: [] });
  assert.equal(empty.asked.length, 0);
  for (const table of ["accounts", "user_venue_roles", "organization_telegram_settings"]) {
    const answers: Record<string, Answer> = { accounts: { data: [{ id: "a" }] } };
    answers[table] = { error: { message: "сбой" } };
    await assert.rejects(readTelegramOrgs(fakeDb(answers).db, "me"), /сбой/, table);
  }
});
