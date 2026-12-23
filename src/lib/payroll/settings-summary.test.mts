import assert from "node:assert/strict";
import test from "node:test";
import {
  latenessSummary, medicalSummary, namesSummary, tasksSummary, tenureSummary, uniformSummary, warningsSummary,
} from "./settings-summary.ts";

const plain = (v: string | string[]) => [v].flat().map((s) => s.replace(/\u00a0|\u202f/g, " "));

test("опоздания: предупреждение, ступени, формула и максимум", () => {
  const rule = { late_grace: 5, late_step: 10, late_amount: 200, late_max: 1000, late_tiers: [{ minutes: 15, amount: 300 }] };
  assert.deepEqual(plain(latenessSummary(rule)), [
    "До 5 мин предупреждение, до 15 мин 300 ₽, дольше 200 ₽ за каждые 10 мин",
    "Не больше 1 000 ₽ за смену",
  ]);
  assert.equal(plain(latenessSummary({ ...rule, late_grace: 0, late_tiers: [] }))[0], "200 ₽ за каждые 10 мин");
});

test("предупреждения: пороги и их отсутствие", () => {
  assert.deepEqual(plain(warningsSummary([{ count: 3, amount: 500 }, { count: 5, amount: 1000 }])),
    ["За месяц: 3 предупреждения — 500 ₽, 5 предупреждений — 1 000 ₽"]);
  assert.equal(warningsSummary([]), "Предупреждения копятся без штрафа");
});

test("медкнижка: выключенное названо прямо", () => {
  const m = {
    reminders: false, reminder_after_hire_days: 1, reminder_before_expiry_days: 30, submission_fine: false,
    submission_after_hire_months: 2, submission_amount: 1000, expiry_fine: true, expiry_amount: 500,
    expiry_frequency: "once_per_expiry_case" as const, reimbursement: false, reimbursement_amount: 0,
    reimbursement_after_exam_months: 3, reimbursement_requires_exam_after_hire: true,
  };
  assert.deepEqual(plain(medicalSummary(m)), ["Не напоминаем", "Штраф: просрочка — 500 ₽", "Компенсации нет"]);
  assert.equal(plain(medicalSummary({ ...m, reminders: true }))[0],
    "Напоминаем через 1 день после приёма и за 30 дней до окончания");
});

test("форма, задачи, стаж и имена", () => {
  assert.deepEqual(plain(uniformSummary({ enabled: true, installments: 2, payment_days: [10, 25] })), ["2 удержания, 10 и 25 числа"]);
  assert.deepEqual(plain(tasksSummary({ missing_enabled: true, missing_kind: "deduction", missing_amount: 500, extra_reward_enabled: true, extra_reward_medium: "bonus" })),
    ["Не выполнена: штраф 500 ₽", "Перенесённая выполнена: премия бонусами"]);
  assert.deepEqual(plain(tenureSummary({ enabled: true, tenure_boundary_days: 90, holidays: [], tenure: [{ days: 365, amount: 1000, discount_percent: 0, roles: ["Бармен"] }] })),
    ["Через 365 дней", "Бонусов до 1 000"]);
  assert.equal(namesSummary(["А", "Б", "В", "Г", "Д", "Е"]), "А, Б, В, Г и ещё 2");
});
