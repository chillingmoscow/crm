import assert from "node:assert/strict";
import test from "node:test";

import type { LooseDb } from "../supabase/loose.ts";
import { telegramHolders } from "./taken.ts";

type Row = Record<string, unknown>;
const read = (row: Row, path: string) =>
  path.split(".").reduce<unknown>((value, key) => (value as Row | null)?.[key], row) ?? null;

/** База в памяти: понимает только фильтры, которыми пользуется `telegramHolders`. */
function fakeDb(tables: Record<string, Row[]>, broken?: string): LooseDb {
  const query = (rows: Row[], failed: boolean): unknown => ({
    select: () => query(rows, failed),
    order: () => query(rows, failed),
    range: (from: number, to: number) => query(rows.slice(from, to + 1), failed),
    eq: (c: string, v: unknown) => query(rows.filter((r) => read(r, c) === v), failed),
    neq: (c: string, v: unknown) => query(rows.filter((r) => read(r, c) !== v), failed),
    is: (c: string, v: unknown) => query(rows.filter((r) => read(r, c) === v), failed),
    in: (c: string, v: unknown[]) => query(rows.filter((r) => v.includes(read(r, c))), failed),
    then: (done: (result: unknown) => unknown) => done(failed ? { data: null, error: { message: "broken" } } : { data: rows, error: null }),
  });
  return { from: (table: string) => query(tables[table] ?? [], table === broken) } as unknown as LooseDb;
}

const member = (user_id: string, over: Row = {}) => ({
  user_id, status: "active", venues: { account_id: "org", archived_at: null }, ...over,
});
const holders = async (tables: Record<string, Row[]>) =>
  Object.fromEntries(await telegramHolders(fakeDb({ accounts: [{ id: "org", owner_id: "owner" }], ...tables }), ["org"], ["100", "200"]));

test("считаются действующие сотрудники и владелец, старая запись с пробелами тоже", async () => {
  const result = await holders({
    user_venue_roles: [member("a"), member("a"), member("b"), member("fired", { status: "fired" }), member("other", { venues: { account_id: "org2", archived_at: null } })],
    profiles: [
      { id: "owner", telegram_id: "200" },
      { id: "a", telegram_id: "100" },
      { id: "b", telegram_id: "@ 100" },
      { id: "fired", telegram_id: "200" },
      { id: "other", telegram_id: "200" },
    ],
  });
  assert.deepEqual(result, { "100": ["a", "b"], "200": ["owner"] });
});

test("подменные: действующий и с незавершённым увольнением; уволенный и переведённый в штат — нет", async () => {
  const people = [
    { id: "works", active: true, casual: true },
    { id: "leaving", active: false, casual: true },
    { id: "gone", active: false, casual: true },
    { id: "converted", active: true, casual: false },
  ];
  const result = await holders({
    payroll_employees: people,
    payroll_casual_contacts: people.map((p) => ({ employee_id: p.id, account_id: "org", telegram_id: "200" })),
    payroll_casual_dismissals: [{ employee_id: "leaving", state: "error" }, { employee_id: "gone", state: "complete" }],
  });
  assert.deepEqual(result, { "100": [], "200": ["works", "leaving"] });
});

test("сбой любого запроса — ошибка, а не «свободен»", async () => {
  const tables = {
    accounts: [{ id: "org", owner_id: "owner" }],
    user_venue_roles: [member("a")],
    profiles: [{ id: "a", telegram_id: "100" }],
    payroll_casual_contacts: [{ employee_id: "works", account_id: "org", telegram_id: "200" }],
    payroll_employees: [{ id: "works", active: true, casual: true }],
    payroll_casual_dismissals: [],
  };
  assert.deepEqual(Object.fromEntries(await telegramHolders(fakeDb(tables), ["org"], ["100", "200"])), { "100": ["a"], "200": ["works"] });
  for (const table of Object.keys(tables)) {
    await assert.rejects(telegramHolders(fakeDb(tables, table), ["org"], ["100", "200"]), /broken/, table);
  }
});
