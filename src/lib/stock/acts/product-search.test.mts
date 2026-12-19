import { test } from "node:test";
import assert from "node:assert/strict";
import { isActProduct, productSearchPattern } from "./product-search.ts";

test("шаблон: «е» и «ё» равны, служебные символы экранируются", () => {
  assert.equal(productSearchPattern("  Мёд "), "%М_д%");
  assert.equal(productSearchPattern("Елка"), "%_лка%");
  assert.equal(productSearchPattern("100%_x\\"), "%100\\%\\_x\\\\%");
  assert.equal(productSearchPattern("   "), null);
});

test("что можно списывать: блюда только порционные", () => {
  assert.equal(isActProduct({ kind: "ingredient", unit: "кг", sellingType: null }), true);
  assert.equal(isActProduct({ kind: "semi_finished", unit: "л", sellingType: null }), true);
  assert.equal(isActProduct({ kind: "dish", unit: "порция", sellingType: "WHOLE" }), true);
  assert.equal(isActProduct({ kind: "dish", unit: "порция", sellingType: "WEIGHT" }), false);
  assert.equal(isActProduct({ kind: "dish", unit: "кг", sellingType: "WHOLE" }), false);
  assert.equal(isActProduct({ kind: "modifier", unit: "шт", sellingType: null }), false);
});
