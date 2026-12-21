import assert from "node:assert/strict";
import { test } from "node:test";

import { unassignedByMonth, type UnassignedDocRow, type UnassignedMarkRow } from "./unassigned-writeoffs.ts";

const doc = (external_id: number, business_date: string, over: Partial<UnassignedDocRow> = {}): UnassignedDocRow => ({
  venue_id: "v",
  external_id,
  missing_at: null,
  business_date,
  processed: true,
  kind: "team",
  lines: [{ id: 1, amount: 100 }],
  ...over,
});
const mark = (external_id: number, over: Partial<UnassignedMarkRow> = {}): UnassignedMarkRow => ({
  venue_id: "v",
  external_id,
  pool: "shared",
  department_id: null,
  employee_id: null,
  ...over,
});
const opts = { activeDepartments: new Set(["d1"]), closedMonths: new Set<string>() };

test("считает проведённые акты без плательщика по месяцам, старые сверху", () => {
  assert.deepEqual(
    unassignedByMonth([doc(3, "2026-12-01"), doc(1, "2026-11-05"), doc(2, "2026-11-30")], [], opts),
    [
      { month: "2026-11", count: 2 },
      { month: "2026-12", count: 1 },
    ],
  );
});

test("разнесённые, черновики, пропавшие и нулевые акты не считаются", () => {
  const docs = [
    doc(1, "2026-12-01"),
    doc(2, "2026-12-01", { processed: false }),
    doc(3, "2026-12-01", { missing_at: "2026-12-02T00:00:00Z" }),
    doc(4, "2026-12-01", { lines: [{ id: 1, amount: 0 }] }),
    doc(5, "2026-12-01"),
  ];
  assert.deepEqual(unassignedByMonth(docs, [mark(1), mark(5, { pool: "excluded" })], opts), []);
});

test("архивное подразделение и неизвестная сумма требуют внимания, как в журнале", () => {
  const docs = [doc(1, "2026-12-01"), doc(2, "2026-12-01"), doc(3, "2026-12-01", { lines: [{ id: 1, amount: null }] })];
  const marks = [
    mark(1, { pool: "department", department_id: "d1" }),
    mark(2, { pool: "department", department_id: "архив" }),
    mark(3),
  ];
  assert.deepEqual(unassignedByMonth(docs, marks, opts), [{ month: "2026-12", count: 2 }]);
});

test("закрытый месяц зарплаты и чужая пометка", () => {
  const docs = [doc(1, "2026-10-10"), doc(2, "2026-11-10")];
  const got = unassignedByMonth(docs, [mark(2, { venue_id: "другое" })], {
    ...opts,
    closedMonths: new Set(["2026-10"]),
  });
  assert.deepEqual(got, [{ month: "2026-11", count: 1 }]);
});
