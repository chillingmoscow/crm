import { test } from "node:test";
import assert from "node:assert/strict";
import {
  actMarker,
  commentNote,
  discardComment,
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
  assert.equal(b.comment, "разбил (Sheerly abc)");
  assert.equal((b.store as { id: number }).id, 1);
  assert.equal((b.store as { title: string }).title, "Основной");
});

test("без комментария — только маркер; без номера — поля номера нет", () => {
  const b = discardInvoiceBody({
    number: null, invoiceDate: 1, reason, storeExternalId: 1, storeTitle: "Основной", actId: "abc", comment: null,
  }) as Rec;
  assert.equal(b.comment, "(Sheerly abc)");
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

test("метка: короткий код в конце, прежний вид узнаётся", () => {
  const id = "af08a11b-67b3-4776-8862-ee00fd25692a";
  assert.equal(actMarker(id), "af08a11b");
  assert.equal(discardComment(id, " Разбит гостями "), "Разбит гостями (Sheerly af08a11b)");
  assert.equal(findMarker("Разбит гостями (Sheerly af08a11b)"), "af08a11b");
  assert.equal(findMarker(`Sheerly:${id} Разбит гостями`), "af08a11b");
  assert.equal(findMarker(`Sheerly:${id}`), "af08a11b");
  // Сотрудник сам написал похожее — метка всё равно последняя.
  assert.equal(findMarker(discardComment(id, "как в (Sheerly 11111111)")), "af08a11b");
  assert.equal(findMarker("просто текст"), null);
  assert.equal(findMarker(null), null);
});

test("комментарий без метки одинаков у нового и прежнего вида", () => {
  assert.equal(commentNote("Разбит гостями (Sheerly af08a11b)"), "Разбит гостями");
  assert.equal(commentNote("Sheerly:af08a11b-67b3 Разбит гостями"), "Разбит гостями");
  assert.equal(commentNote("(Sheerly af08a11b)"), "");
  assert.equal(commentNote("Sheerly:af08a11b-67b3"), "");
  assert.equal(commentNote("[Стандарт] перенос (Sheerly af08a11b)"), "[Стандарт] перенос");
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
  assert.equal(b.comment, "(Sheerly abc)");
});

test("выход акта приготовления без effectiveAmount", () => {
  const b = cookingItemBody({ id: 1, measureUnit: { id: 3 } }, 0.01) as Rec;
  assert.match(String(b.className), /CookingItem$/);
  assert.equal("effectiveAmount" in b, false);
  assert.equal(b.actualAmount, 0.01);
});
