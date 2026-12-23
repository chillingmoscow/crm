import assert from "node:assert/strict";
import { test } from "node:test";
import { PERMISSION_SUBSECTIONS, subsectionCodes } from "./permission-modules.ts";
import {
  DEFAULT_TEMPLATE_ID,
  PERMISSION_TEMPLATES,
  templateCodes,
  templateDiff,
  type TemplateId,
} from "./permission-templates.ts";

const ALL = new Set(PERMISSION_SUBSECTIONS.flatMap((s) => [...subsectionCodes(s)]));

test("шаблоны ссылаются на существующие подразделы и их уровни", () => {
  const ids = PERMISSION_TEMPLATES.map((t) => t.id);
  assert.deepEqual(ids, ["employee", "hostess", "senior", "manager", "accountant"]);
  for (const t of PERMISSION_TEMPLATES) {
    for (const [subId, level] of Object.entries(t.levels)) {
      const s = PERMISSION_SUBSECTIONS.find((x) => x.id === subId);
      assert.ok(s, `${t.label}: нет подраздела ${subId}`);
      assert.ok(s.levels.some((l) => l.id === level), `${t.label}: у «${s.label}» нет уровня ${level}`);
      assert.ok(!(s.floor && level === "own"), `${t.label}: «Своё» у «${s.label}» — пол, в шаблоне не указывается`);
    }
  }
  assert.equal(DEFAULT_TEMPLATE_ID, "employee");
});

test("«Сотрудник»: своя зарплата, свои допродажи, свои акты, чтение базы знаний", () => {
  const codes = templateCodes("employee", ALL);
  for (const c of ["payroll.view_own", "sales.view_own_upsells", "inventory.fill_assigned_documents", "kb.view_pages"]) {
    assert.ok(codes.has(c), c);
  }
  for (const c of ["payroll.view", "sales.view_shifts", "schedule.view_all", "people.view_staff"]) {
    assert.ok(!codes.has(c), c);
  }
});

test("«Хостес» = «Сотрудник» + резервы, гости и рабочая станция", () => {
  const employee = templateCodes("employee", ALL);
  const hostess = templateCodes("hostess", ALL);
  for (const c of employee) assert.ok(hostess.has(c), c);
  for (const c of ["crm.manage_reservations", "crm.manage_guests", "workstation.access"]) assert.ok(hostess.has(c), c);
});

test("акты: оформлять списания и приготовления может каждый шаблон, проводить — только «Управляющий»", () => {
  for (const t of PERMISSION_TEMPLATES) {
    const codes = templateCodes(t.id, ALL);
    for (const c of ["stock.create_acts", "stock.create_cooking"]) assert.ok(codes.has(c), `${t.label}: ${c}`);
    for (const c of ["stock.post_acts", "stock.post_cooking", "stock.post_processing", "stock.create_processing", "stock.create_supplies", "stock.post_supplies"])
      assert.equal(codes.has(c), t.id === "manager", `${t.label}: ${c}`);
  }
});

test("шаблон без права в БД применяется без него и без ошибки", () => {
  const available = new Set([...ALL].filter((c) => c !== "workstation.access"));
  const codes = templateCodes("hostess", available);
  assert.ok(!codes.has("workstation.access"));
  assert.ok(codes.has("crm.manage_reservations"));
});

test("«Старший смены», «Управляющий», «Бухгалтер» — по спецификации", () => {
  const senior = templateCodes("senior", ALL);
  for (const c of ["payroll.view_own", "people.view_staff", "schedule.view_all", "schedule.review", "sales.view_shifts", "crm.view_reservations", "crm.view_guests"]) {
    assert.ok(senior.has(c), `senior: ${c}`);
  }
  assert.ok(!senior.has("payroll.view"));
  const manager = templateCodes("manager", ALL);
  for (const c of ["people.terminate_staff", "people.manage_candidates", "payroll.pay", "people.view_roles", "schedule.shift_publish", "schedule.template_archive", "schedule.checklist_archive", "sales.sync_shifts", "inventory.post_deductions", "inventory.view_products", "inventory.view_stores", "crm.cancel_reservation", "crm.manage_guests", "kb.view_analytics", "finance.view_transactions"]) {
    assert.ok(manager.has(c), `manager: ${c}`);
  }
  for (const c of ["people.manage_roles", "payroll.approve", "sales.plan", "finance.create_transaction"]) {
    assert.ok(!manager.has(c), `manager без ${c}`);
  }
  const accountant = templateCodes("accountant", ALL);
  for (const c of ["payroll.pay", "finance.delete_transaction", "finance.delete_counterparty", "org.view_legal_entities", "org.view_venues", "inventory.view_results", "kb.view_pages"]) {
    assert.ok(accountant.has(c), `accountant: ${c}`);
  }
  assert.ok(!accountant.has("payroll.approve"));
});

test("templateDiff: точное совпадение — пусто, снятое право — подраздел", () => {
  for (const t of PERMISSION_TEMPLATES) {
    assert.deepEqual(templateDiff(t.id, templateCodes(t.id, ALL), ALL), [], t.label);
  }
  const granted = templateCodes("employee", ALL);
  granted.delete("kb.view_pages");
  assert.deepEqual(templateDiff("employee", granted, ALL), ["kb"]);
  const extra = templateCodes("employee", ALL);
  extra.add("schedule.view_all");
  assert.deepEqual(templateDiff("employee", extra, ALL), ["schedule_shifts"]);
});

test("templateDiff не считает расхождением право, которого нет в БД", () => {
  const available = new Set([...ALL].filter((c) => c !== "workstation.access"));
  const id: TemplateId = "hostess";
  assert.deepEqual(templateDiff(id, templateCodes(id, available), available), []);
});

test("кто по шаблону отменяет резервы, тот и удаляет (миграция 497)", () => {
  for (const t of PERMISSION_TEMPLATES) {
    const codes = templateCodes(t.id, ALL);
    assert.equal(codes.has("crm.delete_reservations"), codes.has("crm.cancel_reservation"), t.id);
  }
});
