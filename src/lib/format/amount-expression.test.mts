import assert from "node:assert/strict";
import test from "node:test";

import { AMOUNT_INVALID, amountsError, isAmountInvalid, parseAmountExpression } from "./amount-expression.ts";

const value = (raw: string, negative = false) => parseAmountExpression(raw, negative).value;

test("число: запятая, точка, пробелы разрядов", () => {
  assert.deepEqual(parseAmountExpression("1 200,50"), { value: 1200.5, expression: false, error: null });
  assert.equal(value("480\u00a0000.0"), 480000);
});

test("плюс перед числом принимается: «+1 500,00» из банковской выписки", () => {
  assert.deepEqual(parseAmountExpression("+1 500,00"), { value: 1500, expression: false, error: null });
  assert.equal(value("+1500", true), 1500);
  assert.equal(value("+1200+350"), 1550);
});

test("пусто — null, а не ошибка", () => {
  assert.deepEqual(parseAmountExpression(""), { value: null, expression: false, error: null });
  assert.equal(value(" \u00a0"), null);
});

test("не число — NaN с причиной: форма не примет его за «пусто»", () => {
  for (const raw of ["-", "+", "абв", "12 руб", "1,200.50"]) {
    assert.ok(Number.isNaN(value(raw)), raw);
    assert.equal(parseAmountExpression(raw).error, "Введите сумму числом", raw);
  }
});

test("минус у одиночного числа: как раньше, без разрешения знак отбрасываем", () => {
  assert.equal(value("-50"), 50);
  assert.equal(value("-50", true), -50);
});

test("выражение считается, порядок действий обычный", () => {
  assert.deepEqual(parseAmountExpression("1200+350"), { value: 1550, expression: true, error: null });
  assert.equal(value("1200 − 350,5"), 849.5);
  assert.equal(value("100+3×450"), 1450);
  assert.equal(value("1000/4-50"), 200);
  assert.equal(value("0,1+0,2"), 0.3);
});

test("незаконченное, деление на ноль и отрицательный итог суммой не становятся", () => {
  const unfinished = "Закончите расчёт или введите сумму числом";
  assert.deepEqual(parseAmountExpression("1200+"), { value: NaN, expression: true, error: unfinished });
  assert.equal(parseAmountExpression("1200++5").error, unfinished);
  assert.ok(Number.isNaN(value("100/0")));
  assert.equal(parseAmountExpression("100/0").error, "На ноль делить нельзя");
  assert.ok(Number.isNaN(value("100-350")));
  assert.equal(parseAmountExpression("100-350").error, "Сумма не может быть меньше нуля");
  assert.equal(value("100-350", true), -250);
});

test("форма отличает непрочитанную сумму от пустой и от нуля", () => {
  assert.equal(isAmountInvalid(value("1200+")), true);
  assert.equal(isAmountInvalid(null), false);
  assert.equal(isAmountInvalid(undefined), false);
  assert.equal(isAmountInvalid(0), false);
  assert.equal(amountsError(null, 0, 100), null);
  assert.equal(amountsError(100, value("абв")), AMOUNT_INVALID);
});
