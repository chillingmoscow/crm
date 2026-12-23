import assert from "node:assert/strict";
import test from "node:test";
import { supplyHeaderBody, supplyHeaderMatches, supplyItemBody, supplySums, supplySumsMatch } from "./supply-doc.ts";

const line = { productExternalId: 7, quantity: 2, amountCents: 12640, vatRate: 10 };
const item = { id: 1, product: { id: 7 }, actualAmount: 2, fixedTotalSum: 126.4, fixedVatSum: 11.49, costPriceSum: 141.76 };
const doc = (patch: object = {}, itemPatch: object = {}) => ({
  id: 5, version: 1, documentNumber: "А-1", provider: { id: 3 }, store: { id: 2 }, totalSum: 126.4, totalNds: 11.49,
  invoiceItems: [{ ...item, ...itemPatch }], ...patch,
});

test("суммы строки: сумма первична, НДС внутри", () => {
  assert.deepEqual(supplySums(12640, 10, 2), {
    fixedTotalSum: 126.4, fixedVatSum: 11.49, fixedTotalSumWithoutVat: 114.91, priceWithVat: 63.2, price: 57.455,
  });
  const free = supplySums(10000, 0, 3);
  assert.equal(free.fixedVatSum, 0);
  assert.equal(free.fixedTotalSumWithoutVat, 100);
  assert.equal(free.price, free.priceWithVat);
});

test("тело строки и шапки", () => {
  const body = supplyItemBody({ id: 7, measureUnit: { id: 2 } }, line, 2) as Record<string, unknown>;
  assert.deepEqual(body.measureUnit, { id: 2 });
  assert.equal((body.vat as { id: number }).id, 2);
  assert.equal(body.actualAmount, 2);
  const head = supplyHeaderBody({
    number: "А-1", invoiceDate: 1000, supplier: { externalId: 3, className: "x.Businessman" }, storeExternalId: 2,
    storeTitle: "Кухня", actId: "act", comment: "утро",
  }) as Record<string, unknown>;
  assert.deepEqual(head.provider, { id: 3, className: "x.Businessman" });
  assert.equal(head.comment, "Sheerly:act утро");
  assert.equal(head.paid, false);
});

test("сверка денег: копейка — допуск, дальше — расхождение", () => {
  assert.equal(supplySumsMatch(doc(), [line]), true);
  assert.equal(supplySumsMatch(doc({ totalSum: 126.41 }, { fixedTotalSum: 126.41 }), [line]), true);
  assert.equal(supplySumsMatch(doc({ totalSum: 126.42 }, { fixedTotalSum: 126.42 }), [line]), false);
  assert.equal(supplySumsMatch(doc({ totalNds: 126.4 }, { fixedVatSum: 126.4 }), [line]), false, "вся сумма стала налогом");
  assert.equal(supplySumsMatch(doc({ totalSum: 252.8 }), [line]), false, "итог");
  assert.equal(supplySumsMatch(doc({ invoiceItems: [] }), [line]), false);
  assert.equal(supplySumsMatch(doc({}, { actualAmount: 3 }), [line]), false);
});

test("одна позиция двумя строками с разной ценой сверяется построчно", () => {
  const second = { ...line, amountCents: 5000 };
  const two = doc({ totalSum: 176.4, totalNds: 16.04, invoiceItems: [{ ...item, fixedTotalSum: 50, fixedVatSum: 4.55 }, item] });
  assert.equal(supplySumsMatch(two, [line, second]), true);
});

test("поставщик, номер, склад", () => {
  const want = { supplierExternalId: "3", number: "А-1", storeExternalId: 2 };
  assert.equal(supplyHeaderMatches(doc(), want), true);
  assert.equal(supplyHeaderMatches(doc({ documentNumber: "ПН16780" }), { ...want, number: "" }), true);
  assert.equal(supplyHeaderMatches(doc(), { ...want, number: "" }), false, "номер из бумаги убрали");
  assert.equal(supplyHeaderMatches(doc(), { ...want, number: "А-2" }), false);
  assert.equal(supplyHeaderMatches(doc(), { ...want, supplierExternalId: "4" }), false);
  assert.equal(supplyHeaderMatches(doc(), { ...want, storeExternalId: 9 }), false);
});
