import { test } from "node:test";
import assert from "node:assert/strict";

import {
  deleteBlockerPhrase,
  deleteBlockerSections,
  roleDeleteRefusal,
  venueDeleteRefusal,
} from "./delete-blockers.ts";

test("таблицы сводятся в разделы с суммой записей", () => {
  const sections = deleteBlockerSections([
    { table_name: "public.sales_day_comments", row_count: 2 },
    { table_name: "public.payroll_models", row_count: 1 },
    { table_name: "private.payroll_bonus_batches", row_count: "3" },
    { table_name: "public.schedule_task_history", row_count: 4 },
    { table_name: "public.schedule_qualifications", row_count: 5 },
    { table_name: "public.schedule_runs", row_count: 2 },
    { table_name: "private.supply_payment_links", row_count: 6 },
    { table_name: "public.cash_control_days", row_count: 1 },
    { table_name: "public.finance_settlement_days", row_count: 1 },
    { table_name: "public.reservations", row_count: 3 },
    { table_name: "private.crm_guest_events", row_count: 2 },
  ]);
  assert.deepEqual(sections, [
    { label: "Зарплата", count: 4 },
    { label: "Продажи", count: 2 },
    { label: "Касса и сверки", count: 2 },
    { label: "Резервы", count: 3 },
    { label: "Гости", count: 2 },
    { label: "Задачи графика", count: 4 },
    { label: "Чек-листы", count: 2 },
    { label: "График", count: 5 },
    { label: "Поставки", count: 6 },
  ]);
});

test("статья ФОТ в настройках зарплаты — свой раздел с подсказкой", () => {
  const [section] = deleteBlockerSections([{ table_name: "public.payroll_settings", row_count: 1 }]);
  assert.equal(section.label, "Настройки зарплаты");
  assert.match(section.hint ?? "", /выберите там другую/);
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

test("отказ в удалении заведения: ключ без каскада и проверки истории", () => {
  const sections = [
    { label: "Резервы", count: 1 },
    { label: "Продажи", count: 2 },
  ];
  const want = "Заведение нельзя удалить навсегда: с ним связаны резервы и продажи. Оно останется в архиве";
  assert.equal(venueDeleteRefusal({ code: "23503", message: "update or delete violates…" }, sections), want);
  assert.equal(
    venueDeleteRefusal(
      { code: "P0001", message: "Удалить заведение навсегда нельзя: в нём есть история резервов (1). Оставьте его в архиве" },
      sections,
    ),
    want,
  );
  assert.equal(
    venueDeleteRefusal({ code: "P0001", message: "Удалить заведение навсегда нельзя: в нём есть история. Оно останется в архиве" }, []),
    "Заведение нельзя удалить навсегда: с ним связаны данные, которые нельзя стереть. Оно останется в архиве",
  );
  assert.equal(venueDeleteRefusal({ code: "42501", message: "permission denied" }, sections), null);
});

test("отказ в удалении должности: только ключ без каскада", () => {
  assert.equal(
    roleDeleteRefusal({ code: "23503" }, [{ label: "Кандидаты", count: 1 }]),
    "Должность нельзя удалить: с ней связаны кандидаты",
  );
  assert.equal(
    roleDeleteRefusal({ code: "23503" }, []),
    "Должность нельзя удалить: с ней связаны данные, которые нельзя стереть",
  );
  assert.equal(
    roleDeleteRefusal({ code: "P0001", message: "Статья ФОТ должности выбрана в настройках зарплаты." }, []),
    null,
  );
});
