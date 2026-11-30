import test from "node:test";
import assert from "node:assert/strict";
import { computeAccrual, probationCut, probationEnds } from "./calculate.ts";
import type { PayEmployee, PayModel, PayRule } from "./types.ts";

// Пониженная ставка новичка: месяц от даты трудоустройства, выход −500 ₽, процент −1 п.п.
const employee = {
  id: "e1", account_id: "a", venue_id: "v", quickresto_id: null, name: "Новичок", local_user_id: null,
  role_name: "Бармен", model_id: "m1", hired_on: "2026-11-13", experience_offset_months: 0,
  active: true, opening_balance: 0, opening_confirmed: true,
} as PayEmployee;
const model = {
  id: "m1", name: "Бармен-официант", role_name: "Бармен", basis: "bar", tips: false, experience: false,
  knowledge_amount: 0, food_amount: 0, cleaner_bonus: 0, quickresto_role_id: null, monthly_amount: 0,
  archived: false, extras_enabled: false,
  probation_months: 1, probation_base_cut: 500, probation_percent_cut: 1,
} as PayModel;
const week = (base: number, percent: number) =>
  Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((d) => [String(d), { base, percent }]));
const rule = {
  id: "r1", model_id: "m1", employee_id: null, valid_from: "2026-09-01", created_at: "",
  rates: { 1: week(2500, 6), 2: week(1500, 2) }, experience_steps: {}, monthly_amount: null,
  tenure_requires_exam: false, config: {},
} as PayRule;
const day = (date: string, roleCount = 1, patch: Partial<PayModel> = {}, hired_on: string | null = "2026-11-13") =>
  computeAccrual({
    employee: { ...employee, hired_on }, model: { ...model, ...patch }, rule, date, roleCount,
    tipRecipients: 0, metrics: { bar: 50000 }, extra: null, attendanceIssues: [], adjustments: [],
    cleanerPresent: true,
  });

test("срок: дата приёма + месяцы, короткий месяц — до последнего дня", () => {
  assert.equal(probationEnds("2026-11-13", 1), "2026-12-13");
  assert.equal(probationEnds("2026-01-31", 1), "2026-02-28");
  assert.equal(probationEnds("2026-11-01", 3), "2027-02-01");
});

test("в первый месяц: в одиночку 2000 ₽ + 5%, вдвоём 1000 ₽ + 1%", () => {
  assert.equal(day("2026-11-13").salary, 2000 + 2500);
  assert.equal(day("2026-12-12", 2).salary, 1000 + 500);
  const r = day("2026-11-20");
  assert.match(r.components.find((c) => c.kind === "base")!.basis, /−500 ₽ · ставка новичка до 12\.12\.2026/);
  assert.match(r.components.find((c) => c.kind === "percent")!.basis, /× 5% · бар · ставка новичка, −1%/);
});

test("после срока, до приёма (подменой) и без даты — обычная ставка", () => {
  assert.equal(day("2026-12-13").salary, 2500 + 3000);
  assert.equal(day("2026-11-12").salary, 2500 + 3000);
  assert.equal(day("2026-11-20", 1, {}, null).salary, 2500 + 3000);
});

test("выключено: 0 месяцев или нулевые понижения", () => {
  assert.equal(day("2026-11-20", 1, { probation_months: 0 }).salary, 5500);
  assert.equal(probationCut(employee, { ...model, probation_base_cut: 0, probation_percent_cut: 0 }, "2026-11-20"), null);
  assert.equal(probationCut(employee, { ...model, probation_months: undefined }, "2026-11-20"), null);
});

test("понижение не уводит выход и процент ниже нуля", () => {
  assert.equal(day("2026-11-20", 1, { probation_base_cut: 9000, probation_percent_cut: 9 }).salary, 0);
});
