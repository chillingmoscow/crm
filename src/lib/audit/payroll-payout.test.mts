import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { categoriesToLikePatterns } from "./action-categories.ts";
import { auditModuleOf } from "./modules.ts";
import { HAND_OUT_AUDIT_CODES, handOutPhrase as phrase } from "./payroll-payout-text.ts";

const like = (pattern: string, code: string) =>
  new RegExp(
    `^${pattern
      .split("")
      .map((ch) => (ch === "*" ? ".*" : ch === "_" ? "." : ch.replace(/[.+?^${}()|[\]\\]/g, "\\$&")))
      .join("")}$`,
  ).test(code);
const inCat = (cat: string, code: string) => categoriesToLikePatterns([cat]).some((p) => like(p, code));

const SQL_463 = readFileSync(new URL("../../../supabase/migrations/463_workstation_home.sql", import.meta.url), "utf8");

test("коды отметки «Выдал(а)» из 463 — с фразой", () => {
  const codes = [...new Set([...SQL_463.matchAll(/'(payroll\.payout_plan\.hand[a-z_]+)'/g)].map((m) => m[1]))];
  assert.deepEqual(codes.sort(), ["payroll.payout_plan.hand_out_cancelled", "payroll.payout_plan.handed_out"]);
  assert.deepEqual([...HAND_OUT_AUDIT_CODES].sort(), codes);
});

test("отметка «Выдал(а)»: раздел «Зарплата» и категория «Изменение»", () => {
  for (const code of HAND_OUT_AUDIT_CODES) {
    assert.equal(auditModuleOf(code), "payroll", code);
    assert.ok(inCat("changed", code), `${code} не попадает в «Изменение»`);
    assert.ok(!inCat("deleted", code), `${code} попал в «Удаление»`);
  }
});

test("фразы отметки и её снятия", () => {
  const handOutPhrase = (code: string, d: Record<string, unknown>) => phrase(code, d).replace(/\u00a0/g, " ");
  const d = { rowId: "r", employeeId: "e", name: "Игорь Савин", amount: 18400 };
  assert.equal(handOutPhrase("payroll.payout_plan.handed_out", d), "отметил(а), что выдал(а) на руки Игорь Савин · 18 400 ₽");
  assert.equal(handOutPhrase("payroll.payout_plan.hand_out_cancelled", d), "снял(а) отметку о выдаче на руки Игорь Савин");
  assert.equal(handOutPhrase("payroll.payout_plan.handed_out", { amount: 9300.5 }), "отметил(а), что выдал(а) на руки сотруднику · 9 300,50 ₽");
  assert.equal(handOutPhrase("payroll.payout_plan.handed_out", { name: "Аня" }), "отметил(а), что выдал(а) на руки Аня");
});
