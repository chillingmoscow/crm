import { test } from "node:test";
import assert from "node:assert/strict";
import {
  actMarker,
  cookingInvoiceBody,
  cookingItemBody,
  discardInvoiceBody,
  discardItemBody,
  findMarker,
} from "./qr-body.ts";

type Rec = Record<string, unknown>;
const reason = { id: 7, description: "Прочее", raw: { id: 7, description: "Прочее", withdrawFromStore: true } };

test("шапка акта списания", () => {
  const b = discardInvoiceBody({
    number: "АС2486",
    invoiceDate: 1797717828814,
    reason,
    storeExternalId: 1,
    storeTitle: "Основной",
    actId: "abc",
    comment: "разбил",
  }) as Rec;
  assert.equal(b.customerType, "SPECIAL");
  assert.equal(b.processed, false);
  assert.equal(b.invoiceDate, 1797717828814);
  assert.equal(b.documentNumber, "АС2486");
  assert.equal(b.title, "АС2486");
  assert.equal(b.customerName, "Прочее");
  assert.deepEqual(b.discardReason, reason.raw);
  assert.equal(b.comment, "Sheerly:abc разбил");
  assert.equal((b.store as { id: number }).id, 1);
  assert.equal((b.store as { title: string }).title, "Основной");
});

test("без комментария — только маркер; без номера — поля номера нет", () => {
  const b = discardInvoiceBody({
    number: null, invoiceDate: 1, reason, storeExternalId: 1, storeTitle: "Основной", actId: "abc", comment: null,
  }) as Rec;
  assert.equal(b.comment, "Sheerly:abc");
  assert.ok(!("documentNumber" in b));
});

test("строка акта", () => {
  const unit = { id: 2, name: "кг" };
  const b = discardItemBody({ id: 5, measureUnit: unit }, 0.001) as Rec;
  assert.equal(b.actualAmount, 0.001);
  assert.equal(b.effectiveAmount, 0);
  assert.deepEqual(b.measureUnit, unit);
  assert.equal((b.product as { id: number }).id, 5);
  assert.match(String(b.className), /InvoiceItem$/);
});

test("маркер", () => {
  assert.equal(actMarker("abc"), "Sheerly:abc");
  assert.equal(findMarker("Sheerly:abc разбил"), "abc");
  assert.equal(findMarker("Sheerly:abc"), "abc");
  assert.equal(findMarker("просто текст"), null);
  assert.equal(findMarker(null), null);
});

test("шапка акта приготовления", () => {
  const b = cookingInvoiceBody({
    number: "ПР799",
    invoiceDate: 1,
    storeExternalId: 1,
    storeTitle: "Основной",
    actId: "abc",
    comment: null,
  }) as Rec & { fromStore: { id: number }; store: { id: number } };
  assert.match(String(b.className), /CookingInvoice$/);
  assert.equal(b.fromStore.id, b.store.id);
  assert.equal(b.processed, false);
  assert.ok(String(b.comment).startsWith("Sheerly:"));
});

test("выход акта приготовления без effectiveAmount", () => {
  const b = cookingItemBody({ id: 1, measureUnit: { id: 3 } }, 0.01) as Rec;
  assert.match(String(b.className), /CookingItem$/);
  assert.equal("effectiveAmount" in b, false);
  assert.equal(b.actualAmount, 0.01);
});
