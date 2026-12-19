import { test } from "node:test";
import assert from "node:assert/strict";
import { planQrDocuments, type ActLine } from "./plan.ts";

const line = (id: string, store: number, reason: number | null): ActLine => ({
  id,
  productExternalId: 1,
  productClass: "SingleProduct",
  measureUnitId: 2,
  quantity: 1,
  reasonExternalId: reason,
  storeExternalId: store,
});

test("группы по складу и причине в порядке первого появления", () => {
  assert.deepEqual(
    planQrDocuments([line("a", 1, 8), line("b", 1, 6), line("c", 1, 8)]),
    [
      { storeExternalId: 1, reasonExternalId: 8, lineIds: ["a", "c"] },
      { storeExternalId: 1, reasonExternalId: 6, lineIds: ["b"] },
    ],
  );
});

test("табак на складе 16 — отдельная группа", () => {
  const r = planQrDocuments([line("a", 1, 8), line("t", 16, 8), line("c", 1, 8)]);
  assert.deepEqual(r, [
    { storeExternalId: 1, reasonExternalId: 8, lineIds: ["a", "c"] },
    { storeExternalId: 16, reasonExternalId: 8, lineIds: ["t"] },
  ]);
});

test("пустая причина — своя группа", () => {
  assert.equal(planQrDocuments([line("a", 1, null), line("b", 1, 8)]).length, 2);
  assert.deepEqual(planQrDocuments([]), []);
});
