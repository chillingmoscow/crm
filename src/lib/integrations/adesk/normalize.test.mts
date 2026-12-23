import assert from "node:assert/strict";
import { test } from "node:test";
import { AdeskError, cents, normalizeAccount, normalizeOperation, normalizeRef, ruDay } from "./normalize.ts";

const op = (over: Record<string, unknown> = {}) => ({
  id: 7, isSplitted: false, splitId: null, amount: "1500.50", vat: "0.00", dateIso: "2026-11-02", relatedDateIso: "2026-10-31",
  hasAccrual: true, confirmAccrual: true, bankAccount: { id: 5, name: "Касса", currency: "RUR", amount: "99.00" }, type: 2, description: " Аренда ",
  isPlanned: false, isCommitment: false, isTransfer: false, exchangeRate: 1, tags: null, bankAccountAmount: "10.00", category: { id: 3, name: "Аренда" }, contractor: { id: 9, name: "Дом" }, project: null, ...over,
});
const fails = (over: Record<string, unknown>, what: RegExp) =>
  assert.throws(() => normalizeOperation(op(over)), (e) => e instanceof AdeskError && e.kind === "data" && what.test(e.message));

test("обычная операция: сумма строкой, дата начисления отдельно, меняющийся остаток не берём", () => {
  const o = normalizeOperation(op());
  assert.deepEqual(o, { adesk_id: 7, operation_date: "2026-11-02", accrual_date: "2026-10-31", direction: "expense", amount: "1500.50", currency: "RUR", bank_account: 5, category: 3, contractor: 9, project: null, description: "Аренда", is_planned: false, transfer_id: null, paired_id: null, parts: null, details: { accrual: true } });
  assert.deepEqual(normalizeOperation(op({ bankAccountAmount: "777.00" })), o);
});

test("перевод: номер и вторая сторона обязательны, подпись вместо статьи — не статья", () => {
  const o = normalizeOperation(op({ isTransfer: true, category: { name: "Перевод" }, transferId: 40, pairedTransactionId: 8 }));
  assert.deepEqual([o.transfer_id, o.paired_id, o.category], [40, 8, null]);
  fails({ isTransfer: true, transferId: 40 }, /вторая сторона/);
  fails({ category: { name: "Без номера" } }, /статья/);
});

test("разбитая операция: части должны сойтись с суммой до копейки", () => {
  const part = (amount: string) => ({ amount, relatedDateIso: "2026-10-31", category: { id: 3 }, contractor: null });
  const split = { isSplitted: true, category: undefined, contractor: undefined, isTransfer: undefined, isCommitment: undefined };
  const o = normalizeOperation(op({ ...split, amount: "0.30", parts: [part("0.10"), part("0.20")] }));
  assert.deepEqual([o.category, o.parts?.length, o.parts?.[1].category], [null, 2, 3]);
  fails({ ...split, amount: "0.30", parts: [part("0.10"), part("0.10")] }, /сумма частей/);
  fails({ ...split, parts: [] }, /части/);
});

test("непонятное не угадываем", () => {
  fails({ amount: 1500.5 }, /сумма/); fails({ amount: "0.00" }, /сумма/); fails({ amount: "-5.00" }, /сумма/); fails({ amount: "1.005" }, /сумма/);
  fails({ dateIso: "2026-02-30" }, /дата/); fails({ type: 3 }, /вид/); fails({ id: "7" }, /номер/); fails({ isPlanned: undefined }, /план/); fails({ bankAccount: null }, /счёт/);
  assert.throws(() => normalizeOperation(null));
  // Без номера и даты такую операцию в Adesk не найти.
  fails({ amount: "0.00" }, /Операция 7 от 02\.11\.2026\.$/);
});

test("счёт: отрицательный остаток возможен, даты переводятся", () => {
  const a = normalizeAccount({ id: 5, name: "Касса", currency: "RUR", status: "closed", initialAmount: "100.00", amount: "-3.20", initialAmountDate: "24.02.2022", firstTransactionDate: "25.02.2022", legalEntity: { id: 1 } });
  assert.deepEqual([a.closed, a.amount, a.data.initial_date, a.data.first_date, a.data.legal_entity], [true, "-3.20", "2022-02-24", "2022-02-25", 1]);
  assert.throws(() => normalizeAccount({ id: 5, currency: "RUR", status: "frozen", amount: "1.00" }), /состояние/);
  assert.equal(ruDay("2022-02-24"), null);
});

test("справочник: остаток и время правки не хранятся, иначе строка менялась бы каждый проход", () => {
  assert.deepEqual(normalizeRef("contractor", { id: 2, name: "Дом", balance: "5.00", modified: "x", description: null, category: { id: 1, name: "Аренда", color: "red" } }),
    { kind: "contractor", adesk_id: 2, name: "Дом", data: { group: { id: 1, name: "Аренда" } } });
});

test("копейки", () => assert.deepEqual(["0.30", "-1.05", "12", "7.5"].map(cents), [30, -105, 1200, 750]));
