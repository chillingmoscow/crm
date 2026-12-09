import test from "node:test";
import assert from "node:assert/strict";
import { applyFormCsv, buildFormCsv, parseCsv } from "./form-csv.ts";

const items = [
  { id: "a1", article: "100" },
  { id: "a2", article: "200" },
  { id: "a3", article: null },
];

test("выгрузка читается обратно, дробные с запятой принимаются", () => {
  const csv = buildFormCsv([
    { id: "a1", article: "100", name: 'Чай "Ассам"; крупный', group: "Чай", unit: "кг", value: "" },
    { id: "a2", article: "200", name: "Кофе", group: null, unit: "кг", value: "1.5" },
  ]);
  assert.ok(csv.startsWith("﻿"));
  assert.equal(parseCsv(csv)[1][2], 'Чай "Ассам"; крупный');
  const edited = csv.replace('"1,5"', '"2,25"').replace('"Чай";"кг";""', '"Чай";"кг";"3"');
  const r = applyFormCsv(edited, items);
  assert.deepEqual(r.updates, { a1: "3", a2: "2.25" });
  assert.equal(r.error, null);
});

test("пустой факт не затирает, мусор и чужие строки считаются", () => {
  const csv = "ID;Артикул;Факт\r\na1;;\r\na2;;abc\r\nzzz;;5\r\n;200;7\r\na3;;-1";
  const r = applyFormCsv(csv, items);
  assert.deepEqual(r.updates, { a2: "7" });
  assert.equal(r.blank, 1);
  assert.equal(r.invalid, 2);
  assert.equal(r.unknown, 1);
});

test("файл не из формы — понятная ошибка", () => {
  assert.match(applyFormCsv("a;b\r\n1;2", items).error ?? "", /Факт/);
  assert.match(applyFormCsv("", items).error ?? "", /нет строк/);
});
