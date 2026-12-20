import assert from "node:assert/strict";
import test from "node:test";

import { stockLevels } from "./stock-levels.ts";

const line = (id: string, product: number, quantity: number, reason: number | null = 1, store = 10) => ({
  id,
  productExternalId: product,
  storeExternalId: store,
  reasonExternalId: reason,
  quantity,
});
const item = (product: number, amount: number, storeQuantity: number | null) => ({
  product: { id: product },
  actualAmount: amount,
  storeQuantity,
});

test("остаток до и после по строкам документа", () => {
  const levels = stockLevels(
    [line("a", 100, 2), line("b", 200, 5)],
    [{ storeExternalId: 10, reasonExternalId: 1, items: [item(100, 2, 12), item(200, 5, 3)] }],
  );
  assert.deepEqual(levels, [
    { lineId: "a", before: 12, after: 10 },
    { lineId: "b", before: 3, after: -2 },
  ]);
});

test("одна позиция в двух документах (разные причины) — «станет» с учётом обеих строк", () => {
  const levels = stockLevels(
    [line("a", 100, 2, 1), line("b", 100, 3, 2)],
    [
      { storeExternalId: 10, reasonExternalId: 1, items: [item(100, 2, 4)] },
      { storeExternalId: 10, reasonExternalId: 2, items: [item(100, 3, 4)] },
    ],
  );
  assert.deepEqual(levels, [
    { lineId: "a", before: 4, after: -1 },
    { lineId: "b", before: 4, after: -1 },
  ]);
});

test("две строки одной позиции в документе сопоставляются по количеству", () => {
  const levels = stockLevels(
    [line("a", 100, 1), line("b", 100, 0.5)],
    [{ storeExternalId: 10, reasonExternalId: 1, items: [item(100, 0.5, 2), item(100, 1, 2)] }],
  );
  assert.deepEqual(levels, [
    { lineId: "a", before: 2, after: 0.5 },
    { lineId: "b", before: 2, after: 0.5 },
  ]);
});

test("без остатка в Quick Resto и без документа строки нет", () => {
  const levels = stockLevels(
    [line("a", 100, 1), line("b", 200, 1, 2), { ...line("c", 300, 1), productExternalId: null }],
    [{ storeExternalId: 10, reasonExternalId: 1, items: [item(100, 1, null)] }],
  );
  assert.deepEqual(levels, []);
});
