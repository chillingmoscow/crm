import assert from "node:assert/strict";
import { test } from "node:test";
import { balanceMoney, BankError, controlMoney, money, moscowDay, normalizeSber, normalizeTbank, shiftDay } from "./normalize.ts";

const account = "40702810000000000001";
const t = { operationId: "bank-id", operationStatus: "Transaction", accountNumber: account, accountCurrencyDigitalCode: "643", operationCurrencyDigitalCode: "840", typeOfOperation: "Debit", operationDate: "2026-10-28T22:30:00Z", operationAmount: 10, accountAmount: 975.45, payer: { acct: account }, receiver: { name: "Поставщик", acct: "40702810000000000002" } };

test("T-Bank uses booked account-currency amount and ignores holds", () => {
  const op = normalizeTbank(t, account)!;
  assert.equal(op.amount, "975.45"); assert.equal(op.direction, "expense"); assert.equal(op.counterparty_name, "Поставщик");
  assert.equal(normalizeTbank({ ...t, operationStatus: "Authorization" }, account), null);
});
test("wrong account, missing identity, unknown direction/currency and invalid money fail closed", () => {
  for (const patch of [{ accountNumber: "40702810000000000009" }, { operationId: null }, { typeOfOperation: "Other" }, { accountCurrencyDigitalCode: "840" }, { accountAmount: -1 }, { accountAmount: 1.001 }, { operationDate: "not-a-date" }]) assert.throws(() => normalizeTbank({ ...t, ...patch }, account));
  for (const n of [NaN, Infinity, "1e3", "12345678901234", undefined]) assert.throws(() => money(n));
});
test("Sber DEBIT/CREDIT and Moscow bank timestamps map without shifting the business date", () => {
  const raw = { uuid: "sber-id", amount: { amount: 100.01, currencyName: "RUB" }, direction: "CREDIT", operationDate: "2026-10-29T00:30:00", rurTransfer: { payerName: "Клиент", payeeName: "Наше ООО" } };
  const op = normalizeSber(raw);
  assert.equal(op.direction, "income"); assert.equal(op.counterparty_name, "Клиент"); assert.equal(op.occurred_at, "2026-10-28T21:30:00.000Z");
  assert.equal(normalizeSber({ ...raw, direction: "DEBIT" }).counterparty_name, "Наше ООО");
  assert.throws(() => normalizeSber({ ...raw, uuid: undefined }));
});
test("daily windows cross months and Moscow midnight correctly", () => {
  assert.equal(moscowDay(new Date("2026-10-28T21:01:00Z")), "2026-10-29");
  assert.equal(shiftDay("2026-10-31", 1), "2026-11-01");
  assert.equal(shiftDay("2026-03-01", -1), "2026-02-28");
});
test("контрольная цифра терпит хвост дробной арифметики, но не выдумывает копейки", () => {
  assert.equal(controlMoney(0.1 + 0.2), "0.30"); assert.equal(controlMoney("12.50"), "12.50"); assert.equal(controlMoney(-0), "0.00");
  for (const v of [null, undefined, "", "abc", NaN, 1.005]) assert.equal(controlMoney(v), null);
  assert.equal(balanceMoney(0.1 + 0.2), "0.30");
  assert.throws(() => balanceMoney(undefined), /не назвал остаток/);
});
test("вид ошибки по ответу банка", () => {
  const kind = (status: number) => new BankError("x", status).kind;
  assert.deepEqual([401, 403, 202, 429, 503, 400, 404, 0].map(kind), ["access", "access", "temporary", "temporary", "temporary", "data", "data", "data"]);
});
