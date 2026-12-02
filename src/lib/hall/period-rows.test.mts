import { test } from "node:test";
import assert from "node:assert/strict";
import { periodRows, type HallPeriodData } from "./period-rows.ts";
import type { HallDayReservation } from "./map.ts";
import type { HallTable } from "./types.ts";

const table = (id: string, hallId: string): HallTable => ({ id, hallId, code: id, name: id } as HallTable);
const res = (id: string, startMin: number, tableId: string): HallDayReservation =>
  ({ id, startMin, tableIds: [tableId] } as HallDayReservation);

const data: HallPeriodData = {
  from: "2026-12-01", to: "2026-12-07",
  tables: [table("t1", "h1"), table("t2", "h2")],
  days: [
    { date: "2026-12-03", reservations: [res("b", 1200, "t1"), res("a", 1100, "t2")] },
    { date: "2026-12-01", reservations: [res("c", 1000, "t1")] },
    { date: "2026-12-09", reservations: [res("out", 900, "t1")] },
  ],
};
const live = { businessDate: "2026-12-05", reservations: [] as HallDayReservation[], tables: [table("t3", "h1")] };

test("rows: by date, then by time; reservations out of the period are dropped", () => {
  const rows = periodRows(data, live, { from: "2026-12-01", to: "2026-12-07" }, null);
  assert.deepEqual(rows.map((r) => `${r.listDate}:${r.id}`), ["2026-12-01:c", "2026-12-03:a", "2026-12-03:b"]);
});

test("rows: the open day comes from the screen, not from the period response", () => {
  const fresh = { ...live, businessDate: "2026-12-03", reservations: [res("new", 800, "t1")] };
  const rows = periodRows(data, fresh, { from: "2026-12-01", to: "2026-12-07" }, null);
  assert.deepEqual(rows.map((r) => r.id), ["c", "new"]);
});

test("rows: hall filter keeps reservations with a table in the chosen hall", () => {
  const rows = periodRows(data, live, { from: "2026-12-01", to: "2026-12-07" }, ["h2"]);
  assert.deepEqual(rows.map((r) => r.id), ["a"]);
});

test("rows: no data yet — only the open day", () => {
  const open = { ...live, businessDate: "2026-12-02", reservations: [res("x", 1, "t3")] };
  assert.deepEqual(periodRows(null, open, { from: "2026-12-01", to: "2026-12-07" }, null).map((r) => r.id), ["x"]);
});
