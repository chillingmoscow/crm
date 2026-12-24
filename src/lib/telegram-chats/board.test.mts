import assert from "node:assert/strict";
import test from "node:test";
import type { LooseDb } from "../supabase/loose.ts";
import { readDiscrepant, readVenueBoard } from "./board.ts";
import { chatSummary, hasDiscrepancy } from "./summary.ts";

type Row = Record<string, unknown>;

/** База в памяти: фильтр по колонке, которой в строке нет, её не отсеивает. */
function fakeDb(tables: Record<string, Row[]>, reads: string[] = []) {
  const get = (r: Row, path: string) => path.split(".").reduce<unknown>((v, k) => (v as Row | null)?.[k], r);
  return {
    from(table: string) {
      reads.push(table);
      const filters: ((r: Row) => boolean)[] = [];
      let range: [number, number] = [0, 999];
      const matched = () => (tables[table] ?? []).filter((r) => filters.every((keep) => keep(r))).slice(range[0], range[1] + 1);
      const q = {
        select: () => q,
        order: () => q,
        eq: (c: string, v: unknown) => (filters.push((r) => get(r, c) === undefined || get(r, c) === v), q),
        is: (c: string) => (filters.push((r) => get(r, c) == null), q),
        in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(get(r, c))), q),
        range: (a: number, b: number) => ((range = [a, b]), q),
        limit: (n: number) => ((range = [0, n - 1]), q),
        maybeSingle: async () => ({ data: matched()[0] ?? null, error: null }),
        then: (done: (v: unknown) => unknown) => Promise.resolve({ data: matched(), error: null }).then(done),
      };
      return q;
    },
  } as unknown as LooseDb;
}

const member = (user_id: string, venue_id: string, over: Row = {}) =>
  ({ id: `${user_id}-${venue_id}`, user_id, venue_id, role_id: "cook", status: "active", fired_at: null, venues: { account_id: "org", archived_at: null }, ...over });
const casual = (id: string, venue_id: string, over: Row = {}) =>
  ({ id, account_id: "org", venue_id, role_id: "cook", name: `Подменный ${id}`, casual: true, active: true, ...over });
const profile = (id: string, first_name: string) => ({ id, telegram_id: "1", first_name, last_name: null, avatar_url: null });

const tables = () => ({
  venues: [{ id: "v1", account_id: "org", archived_at: null }, { id: "v2", account_id: "org", archived_at: null }],
  organization_telegram_settings: [{ account_id: "org", secret: "s" }],
  telegram_chats: [{ account_id: "org", chat_id: "a", title: "a", invite: true, role_ids: [], archived_at: null }],
  user_venue_roles: [
    member("here", "v1"),
    member("fired", "v1", { status: "fired", fired_at: "2030-01-01" }),
    member("elsewhere", "v2"),
  ],
  profiles: [profile("here", "Анна"), profile("fired", "Борис"), profile("elsewhere", "Вера")],
  payroll_employees: [casual("c1", "v1"), casual("c2", "v2"), casual("c3", "v1", { active: false })],
  payroll_casual_contacts: [],
  staff_telegram_actions: ["c1", "c2", "c3"].map((user_id) => ({ id: user_id, account_id: "org", user_id, kind: "invite" })),
  telegram_chat_memberships: [],
});

test("the venue board has its active staff and casual workers only", async () => {
  const board = await readVenueBoard(fakeDb(tables()), "org", "v1");
  assert.equal(board.ready, true);
  assert.deepEqual(board.people.map((p) => [p.personId, p.name, p.casual]), [["here", "Анна", false], ["c1", "Подменный c1", true]]);
});

test("a venue of another account, or a bot without chats, gives nothing", async () => {
  assert.equal((await readVenueBoard(fakeDb(tables()), "other", "v1")).ready, false);
  const empty = await readVenueBoard(fakeDb({ ...tables(), telegram_chats: [] }), "org", "v1");
  assert.deepEqual([empty.ready, empty.people], [false, []]);
});

test("на главной те же люди, что в таблице: не состоит, лишний, нет Telegram ID — без скрытого и убранных", async () => {
  const staff = ["absent", "member", "unknown", "unchecked", "extra", "no-id", "owner", "removed", "removed-other", "hidden", "hidden-other", "ignored"];
  const row = (person_id: string, chat_id: string, status: string) => ({ account_id: "org", person_id, chat_id, status, checked_at: "2030-01-01", confirmedAt: null });
  const mark = (person_id: string, chat_id: string) => ({ account_id: "org", person_id, chat_id });
  const db = fakeDb({
    ...tables(),
    telegram_chats: [["a", ["cook"]], ["b", ["cook"]], ["chef", ["chef"]]].map(([id, role_ids]) => ({ account_id: "org", chat_id: id, title: id, invite: true, role_ids, archived_at: null })),
    user_venue_roles: [...staff.map((id) => member(id, "v1", id === "owner" ? { role_id: "owner" } : {})), member("elsewhere", "v2")],
    profiles: [...staff, "elsewhere"].map((id) => ({ ...profile(id, id), telegram_id: id === "no-id" ? null : "1" })),
    payroll_employees: [casual("c1", "v1"), casual("c3", "v1")],
    payroll_casual_contacts: ["c1", "c3"].map((employee_id) => ({ employee_id, telegram_id: "5" })),
    telegram_chat_memberships: [
      row("absent", "a", "absent"), row("member", "a", "member"), row("member", "chef", "absent"), row("unknown", "a", "unknown"),
      row("extra", "chef", "member"), row("owner", "chef", "member"), row("elsewhere", "a", "absent"),
      row("removed", "a", "absent"), row("removed-other", "a", "absent"), row("removed-other", "b", "absent"),
      row("hidden", "a", "absent"), row("hidden-other", "a", "absent"), row("hidden-other", "b", "absent"), row("ignored", "a", "absent"),
      row("c1", "a", "absent"), row("c3", "a", "absent"),
    ],
    telegram_chat_blocks: [mark("removed", "a"), mark("removed-other", "a")],
    telegram_chat_ignores: [mark("hidden", "a"), mark("hidden-other", "a"), mark("ignored", "*"), mark("c1", "*")],
  });
  const home = (await readDiscrepant(db, "org", "v1")).map((p) => p.personId);
  assert.deepEqual([...home].sort(), ["absent", "c3", "extra", "hidden-other", "no-id", "removed-other"]);
  const board = await readVenueBoard(db, "org", "v1");
  const table = board.people.filter((p) => hasDiscrepancy(chatSummary(p, board.chats, board.rows, board.marks))).map((p) => p.personId);
  assert.deepEqual(table, home);
});
