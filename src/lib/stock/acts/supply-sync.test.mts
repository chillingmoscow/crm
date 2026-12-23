import { test } from "node:test";
import assert from "node:assert/strict";
import { diffDirectory, parsePaymentAccounts, parseSuppliers, parseVatRates } from "./supply-sync.ts";

const row = (id, title, deleted = false) => ({ external_id: id, class_name: "O", title, deleted });

test("поставщики: название — краткое, полное или номер; без класса не берём", () => {
  assert.deepEqual(
    parseSuppliers([
      { id: 1, className: "O", shortName: " ООО «Пример» ", fullName: "Полное" },
      { id: 2, className: "B", shortName: "", fullName: "ИП Пример" },
      { id: 3, className: "N", deleted: true },
      { id: 4, shortName: "Без класса" },
    ]),
    [
      { external_id: "1", class_name: "O", title: "ООО «Пример»", deleted: false },
      { external_id: "2", class_name: "B", title: "ИП Пример", deleted: false },
      { external_id: "3", class_name: "N", title: "Поставщик №3", deleted: true },
    ],
  );
});

test("ставки НДС: только «в том числе»", () => {
  assert.deepEqual(
    parseVatRates([
      { id: 1, value: 0, taxType: "priceIncludesVat" },
      { id: 6, value: 22, taxType: "priceIncludesVat" },
      { id: 7, value: 10, taxType: "priceExcludesVat" },
      { id: 8 },
    ]),
    [
      { external_id: 1, value: 0, deleted: false },
      { external_id: 6, value: 22, deleted: false },
    ],
  );
});

test("сравнение: новое, изменённое, пропавшее и вернувшееся", () => {
  assert.deepEqual(diffDirectory([row("1", "А"), row("2", "Б"), row("3", "В"), row("4", "Г", true)], [row("1", "А"), row("2", "Б2"), row("4", "Г"), row("5", "Д")]), [
    row("2", "Б2"),
    row("4", "Г"),
    row("5", "Д"),
    row("3", "В", true),
  ]);
});

test("пустой ответ никого не удаляет", () => {
  assert.deepEqual(diffDirectory([row("1", "А")], []), []);
});

test("счета оплаты: название — в name", () => {
  assert.deepEqual(parsePaymentAccounts([{ id: 3, name: " Касса " }, { id: 4, name: "", deleted: true }, { name: "Без id" }]), [
    { external_id: 3, title: "Касса", deleted: false },
    { external_id: 4, title: "Счёт №4", deleted: true },
  ]);
});
