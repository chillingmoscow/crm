import assert from "node:assert/strict";
import { test } from "node:test";

import {
  emptySupplyForm,
  readSupplyDraft,
  supplyBlocker,
  supplyFormFromCard,
  supplyFormTotals,
  supplyNumberIssue,
  supplyStore,
  supplyVatRate,
  toSupplyLines,
  type SupplyForm,
  type SupplyFormOptions,
} from "./supply-form.ts";
import type { StockActCard } from "./card.ts";

const KEY = "11111111-1111-4111-8111-111111111111";
const PRODUCT = "22222222-2222-4222-8222-222222222222";
const NOW = Date.parse("2026-12-23T12:00:00Z");
const options: SupplyFormOptions = {
  suppliers: [
    { externalId: "7", title: "Ромашка", recent: true },
    { externalId: "8", title: "Василёк", recent: false },
  ],
  stores: [
    { externalId: 1, title: "Бар" },
    { externalId: 2, title: "Кухня" },
  ],
  rates: [0, 10, 22],
  defaults: { "7": { storeExternalId: 2, vatRate: 10 } },
  defaultStoreId: 1,
  canPost: false,
  timezone: "Europe/Moscow",
};
const product = { id: PRODUCT, name: "Лимон", kind: "ingredient", unitName: "кг", groupName: null, photoUrl: null, photoFullUrl: null };
const line = (over = {}) => ({ key: "a", product, quantity: "2,5", amount: "1 234,50", vatRate: null, ...over });
const form = (over: Partial<SupplyForm> = {}): SupplyForm => ({
  ...emptySupplyForm(KEY),
  supplierId: "7",
  number: "УТ-15",
  lines: [line()],
  ...over,
});

test("склад и НДС — как в прошлой накладной поставщика, выбор человека сильнее", () => {
  assert.equal(supplyStore(form(), options), 2);
  assert.equal(supplyVatRate(form(), options), 10);
  assert.equal(supplyStore(form({ storeId: 1 }), options), 1);
  assert.equal(supplyVatRate(form({ vatRate: 0 }), options), 0);
});

test("новый поставщик: склад актов, а ставку называет человек", () => {
  const fresh = form({ supplierId: "8" });
  assert.equal(supplyStore(fresh, options), 1);
  assert.equal(supplyVatRate(fresh, options), null);
  assert.equal(supplyBlocker(fresh, options, NOW), "Выберите НДС");
});

test("правка: убранные склад и ставку другими молча не заменяем", () => {
  const edit = form({ actId: KEY, revision: 2, storeId: 9, vatRate: 18 });
  assert.equal(supplyStore(edit, options), null);
  assert.equal(supplyVatRate(edit, options), null);
});

test("номер: «б/н» нельзя, «Без номера» — отметкой", () => {
  for (const number of ["б/н", "Б.Н.", "бн", "Без номера"]) assert.match(supplyNumberIssue({ number, noNumber: false })!, /Без номера/);
  assert.equal(supplyNumberIssue({ number: "", noNumber: false }), "Укажите номер накладной");
  assert.equal(supplyNumberIssue({ number: "", noNumber: true }), null);
  assert.equal(supplyNumberIssue({ number: "15/2", noNumber: false }), null);
});

test("почему нельзя сохранить — по порядку полей", () => {
  assert.equal(supplyBlocker(form(), options, NOW), null);
  assert.equal(supplyBlocker(emptySupplyForm(KEY), options, NOW), "Выберите поставщика");
  assert.match(supplyBlocker(form({ supplierId: "99" }), options, NOW)!, /больше нет в Quick Resto/);
  assert.equal(supplyBlocker(form({ when: { date: "2026-12-24", time: "10:00" } }), options, NOW), "Дата накладной ещё не наступила");
  assert.equal(supplyBlocker(form({ lines: [] }), options, NOW), "Добавьте позицию");
  assert.equal(supplyBlocker(form({ lines: [line({ quantity: "" })] }), options, NOW), "Лимон: укажите количество");
  assert.equal(supplyBlocker(form({ lines: [line({ amount: "12,345" })] }), options, NOW), "Лимон: проверьте сумму");
  assert.equal(supplyBlocker(form({ lines: [line({ amount: "0" })] }), options, NOW), null);
});

test("итог считает введённое; НДС — только когда ставка известна", () => {
  const two = form({ lines: [line({ amount: "110" }), line({ key: "b", amount: "122", vatRate: 22 }), line({ key: "c", amount: "" })] });
  assert.deepEqual(supplyFormTotals(two, 10), { amountCents: 23200, vatCents: 3200 });
  assert.deepEqual(supplyFormTotals(two, null), { amountCents: 23200, vatCents: null });
});

test("строки для базы: своя ставка строки или общая", () => {
  assert.deepEqual(toSupplyLines(form({ lines: [line(), line({ key: "b", vatRate: 0 })] }), 10), [
    { productId: PRODUCT, quantity: 2.5, amountCents: 123450, vatRate: 10 },
    { productId: PRODUCT, quantity: 2.5, amountCents: 123450, vatRate: 0 },
  ]);
});

test("правка открывает накладную как была; общая ставка — самая частая", () => {
  const cardLine = (id: string, amountCents: number, vatRate: number) => ({
    id, productId: PRODUCT, name: "Лимон", unitName: "кг", productKind: "ingredient", quantity: 1.5,
    catalogPhotoUrl: null, catalogPhotoFullUrl: null, storeBefore: null, amountCents, vatRate,
  });
  const card = {
    id: KEY, revision: 3, occurredAt: "2026-12-20T09:00:00Z", comment: null, photos: [],
    supply: { supplierExternalId: "7", supplierName: "Ромашка", number: "", storeExternalId: 2, storeTitle: "Кухня", hold: false },
    lines: [cardLine("a", 10050, 10), cardLine("b", 20000, 22), cardLine("c", 5, 10)],
  } as unknown as StockActCard;
  const opened = supplyFormFromCard(card, KEY);
  assert.equal(opened.noNumber, true);
  assert.equal(opened.vatRate, 10);
  assert.deepEqual(opened.lines.map((l) => [l.quantity, l.amount, l.vatRate]), [["1,5", "100,50", null], ["1,5", "200", 22], ["1,5", "0,05", null]]);
  assert.equal(supplyBlocker(opened, options, NOW), null);
});

test("черновик: переживает JSON, испорченный — null, правка без ревизии — null", () => {
  const draft = form({ storeId: 1, vatRate: 22, lines: [line({ vatRate: 0 })] });
  assert.deepEqual(readSupplyDraft(JSON.parse(JSON.stringify(draft))), draft);
  assert.equal(readSupplyDraft({ requestKey: "x", lines: [] }), null);
  assert.equal(readSupplyDraft({ ...draft, actId: KEY, revision: null }), null);
});
