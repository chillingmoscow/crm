import assert from "node:assert/strict";
import { test } from "node:test";

import { postedTodayText as text, type PostedToday } from "./posted-today.ts";

const money = (amount: number, currency: string) => `${amount} ${currency}`;
// Число и слово склеены неразрывным пробелом: в ожиданиях он обычный.
const postedTodayText = (rows: PostedToday[], format: typeof money) =>
  text(rows, format)?.replaceAll("\u00a0", " ") ?? null;

test("платежей не было — строки нет", () => {
  assert.equal(postedTodayText([], money), null);
});

test("одни расходы в одной валюте — общая сумма", () => {
  const rows = [
    { type: "expense", amount: 1000.1, currency: "RUB" },
    { type: "expense", amount: 200.2, currency: "RUB" },
  ];
  assert.equal(postedTodayText(rows, money), "Сегодня проведено: 2 повторяющихся платежа на 1200.3 RUB");
});

test("один платёж", () => {
  assert.equal(
    postedTodayText([{ type: "income", amount: 500, currency: "RUB" }], money),
    "Сегодня проведено: 1 повторяющийся платёж на 500 RUB",
  );
});

test("доходы, расходы и валюты не складываются", () => {
  const rows = [
    { type: "income", amount: 500, currency: "RUB" },
    { type: "expense", amount: 100, currency: "RUB" },
    { type: "expense", amount: 7, currency: "USD" },
  ];
  assert.equal(
    postedTodayText(rows, money),
    "Сегодня проведено: 3 повторяющихся платежа, расходы 100 RUB, расходы 7 USD, доходы 500 RUB",
  );
});

test("сумма хотя бы одной операции не видна — только число", () => {
  const rows = Array.from({ length: 5 }, (_, i) => ({
    type: "expense",
    amount: i === 0 ? null : 10,
    currency: i === 0 ? null : "RUB",
  }));
  assert.equal(postedTodayText(rows, money), "Сегодня проведено: 5 повторяющихся платежей");
});
