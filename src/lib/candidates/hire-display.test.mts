import test from "node:test";
import assert from "node:assert/strict";
import { ruleLines, splitFullName } from "./hire-display.ts";

test("анкета «Фамилия Имя Отчество» делится на фамилию и имя с отчеством", () => {
  assert.deepEqual(splitFullName("Бикбов Руслан Ильдусович"), { last: "Бикбов", first: "Руслан Ильдусович" });
  assert.deepEqual(splitFullName("Иванов Пётр"), { last: "Иванов", first: "Пётр" });
  assert.deepEqual(splitFullName("  Пётр "), { last: "", first: "Пётр" });
});

test("условия: выход, процент, питание, чаевые", () => {
  const rates = { "1": { "1": { base: 4500, percent: 5 }, "2": { base: 4500, percent: 5 } }, "2": { "1": { base: 2800, percent: 3 } } };
  const lines = ruleLines({ valid_from: "2026-11-01", monthly_amount: 0, rates, config: { basis: "bar", food_amount: 300, tips: true } });
  assert.deepEqual(lines.map((l) => l.label), ["Выход за смену", "Процент", "Питание за выход", "Чаевые"]);
  assert.match(lines[0].value, /в одиночку 4\s?500 ₽, вдвоём 2\s?800 ₽/);
  assert.match(lines[1].value, /5%.*3%.*продажи бара/);
});

test("пустые ставки не рисуют нули", () => {
  const lines = ruleLines({ valid_from: "2026-11-01", monthly_amount: 0, rates: {}, config: {} });
  assert.deepEqual(lines, [{ label: "Оплата", value: "ставки не заданы" }]);
});
