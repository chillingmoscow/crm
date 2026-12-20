import { test } from "node:test";
import assert from "node:assert/strict";
import { cookingComponents, type RouteCardRow } from "./cooking.ts";

const row = (over: Partial<RouteCardRow>): RouteCardRow => ({
  componentId: 90,
  componentClassName: "SingleProduct",
  name: "Сахар / Песок",
  unitName: "кг",
  qty: 0.7,
  pack: 0.9,
  storeQuantity: 2.79975,
  component: {},
  ...over,
});

test("сироп ПР799: выход 0,01", () => {
  const out = cookingComponents(
    [row({}), row({ componentId: 2638, name: "Вода из фильтра", unitName: "л", qty: 0.6, storeQuantity: null })],
    0.01,
  );
  assert.deepEqual(
    out.map((c) => [c.componentId, c.quantity]),
    [[90, 0.00778], [2638, 0.00667]],
  );
});

test("одинаковые компоненты суммируются", () => {
  const out = cookingComponents([row({ qty: 1, pack: 1 }), row({ qty: 2, pack: 1 })], 2);
  assert.equal(out.length, 1);
  assert.equal(out[0].quantity, 6);
});

test("пустая техкарта", () => {
  assert.deepEqual(cookingComponents([], 1), []);
});

test("pack 0 — ошибка", () => {
  assert.throws(() => cookingComponents([row({ pack: 0 })], 1), /заполнена неверно/);
});
