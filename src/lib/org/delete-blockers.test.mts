import { test } from "node:test";
import assert from "node:assert/strict";

import { deleteBlockerPhrase, deleteBlockerSections } from "./delete-blockers.ts";

test("таблицы сводятся в разделы с суммой записей", () => {
  const sections = deleteBlockerSections([
    { table_name: "public.sales_day_comments", row_count: 2 },
    { table_name: "public.payroll_models", row_count: 1 },
    { table_name: "private.payroll_bonus_batches", row_count: "3" },
    { table_name: "public.schedule_task_history", row_count: 4 },
    { table_name: "public.schedule_qualifications", row_count: 5 },
    { table_name: "private.supply_payment_links", row_count: 6 },
  ]);
  assert.deepEqual(sections, [
    { label: "Зарплата", count: 4 },
    { label: "Продажи", count: 2 },
    { label: "Задачи графика", count: 4 },
    { label: "График", count: 5 },
    { label: "Поставки", count: 6 },
  ]);
});

test("незнакомая таблица — «Другие данные», а не пропуск", () => {
  assert.deepEqual(deleteBlockerSections([{ table_name: "public.new_history", row_count: 7 }]), [
    { label: "Другие данные", count: 7 },
  ]);
});

test("пустые и нулевые строки не дают раздела", () => {
  assert.deepEqual(deleteBlockerSections([{ table_name: "public.payroll_models", row_count: 0 }]), []);
  assert.deepEqual(deleteBlockerSections([]), []);
});

test("фраза отказа перечисляет разделы через запятую и «и»", () => {
  assert.equal(deleteBlockerPhrase([{ label: "Зарплата", count: 1 }]), "зарплата");
  assert.equal(
    deleteBlockerPhrase([
      { label: "Зарплата", count: 1 },
      { label: "Продажи", count: 1 },
      { label: "График", count: 1 },
    ]),
    "зарплата, продажи и график",
  );
  assert.equal(deleteBlockerPhrase([]), "");
});
