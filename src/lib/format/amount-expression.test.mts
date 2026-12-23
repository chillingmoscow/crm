import assert from "node:assert/strict";
import test from "node:test";

import { parseAmountExpression } from "./amount-expression.ts";

const value = (raw: string, negative = false) => parseAmountExpression(raw, negative).value;

test("число: запятая, точка, пробелы разрядов", () => {
  assert.deepEqual(parseAmountExpression("1 200,50"), { value: 1200.5, expression: false });
  assert.equal(value("480\u00a0000.0"), 480000);
  assert.equal(value(""), null);
  assert.equal(value("-"), null);
  assert.equal(value("абв"), null);
});

test("минус у одиночного числа: как раньше, без разрешения знак отбрасываем", () => {
  assert.equal(value("-50"), 50);
  assert.equal(value("-50", true), -50);
});

test("выражение считается, порядок действий обычный", () => {
  assert.deepEqual(parseAmountExpression("1200+350"), { value: 1550, expression: true });
  assert.equal(value("1200 − 350,5"), 849.5);
  assert.equal(value("100+3×450"), 1450);
  assert.equal(value("1000/4-50"), 200);
  assert.equal(value("0,1+0,2"), 0.3);
});

test("незаконченное, деление на ноль и отрицательный итог суммой не становятся", () => {
  assert.deepEqual(parseAmountExpression("1200+"), { value: null, expression: true });
  assert.equal(value("100/0"), null);
  assert.equal(value("100-350"), null);
  assert.equal(value("100-350", true), -250);
  assert.equal(value("1200++5"), null);
});
