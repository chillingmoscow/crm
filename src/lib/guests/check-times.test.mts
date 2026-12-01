import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCheckTimes } from "./check-times.ts";

test("полный чек: стол и оба времени", () => {
  const r = parseCheckTimes(7, {
    id: 7,
    table: { id: 12, title: "5" },
    tableOrderCreateTime: 1764622800000,
    createDate: "2025-12-01T22:10:00+03:00",
  });
  assert.deepEqual(r, {
    orderId: 7,
    openedAt: new Date(1764622800000).toISOString(),
    closedAt: "2025-12-01T19:10:00.000Z",
    tableId: 12,
    tableTitle: "5",
  });
});

test("чек в обёртке data и без стола", () => {
  const r = parseCheckTimes(7, { data: { id: 7, table: null, createDate: 1764622800000 } });
  assert.equal(r.tableId, null);
  assert.equal(r.tableTitle, null);
  assert.equal(r.openedAt, null);
  assert.equal(r.closedAt, new Date(1764622800000).toISOString());
});

test("null (чека нет в Quick Resto) — все поля null", () => {
  assert.deepEqual(parseCheckTimes(7, null), {
    orderId: 7, openedAt: null, closedAt: null, tableId: null, tableTitle: null,
  });
});

test("чужой id в ответе — исключение", () => {
  assert.throws(() => parseCheckTimes(7, { id: 8 }), /Детали относятся к другому чеку/);
});
