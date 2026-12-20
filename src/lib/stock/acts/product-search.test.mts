import { test } from "node:test";
import assert from "node:assert/strict";
import { isActProduct, isCookingProduct, productSearchFilter, productSearchPattern, productSearchWords } from "./product-search.ts";

test("шаблон: «е» и «ё» равны, служебные символы экранируются", () => {
  assert.equal(productSearchPattern("  Мёд "), "%М_д%");
  assert.equal(productSearchPattern("Елка"), "%_лка%");
  assert.equal(productSearchPattern("100%_x\\"), "%100\\%\\_x\\\\%");
  assert.equal(productSearchPattern("   "), null);
});

test("финальное ревью п. 8: слова в любом порядке, каждое — в названии или артикуле", () => {
  assert.deepEqual(productSearchWords("  мята   табак "), ["мята", "табак"]);
  assert.deepEqual(productSearchWords("a b c d e f g"), ["a", "b", "c", "d", "e"]);
  assert.equal(
    productSearchFilter("мёд Табак"),
    'and(or(name.ilike."%м_д%",article.ilike."%м_д%"),or(name.ilike."%Табак%",article.ilike."%Табак%"))',
  );
  assert.equal(productSearchFilter("   "), null);
});

test("фильтр: запятые, скобки, кавычки и обратная косая не ломают разбор PostgREST", () => {
  assert.equal(productSearchFilter("(0,5)"), 'and(or(name.ilike."%(0,5)%",article.ilike."%(0,5)%"))');
  assert.equal(productSearchFilter('EL"1'), 'and(or(name.ilike."%EL\\"1%",article.ilike."%EL\\"1%"))');
  assert.equal(productSearchFilter("100%"), 'and(or(name.ilike."%100\\\\%%",article.ilike."%100\\\\%%"))');
});

test("что можно списывать: блюда только порционные", () => {
  assert.equal(isActProduct({ kind: "ingredient", unit: "кг", sellingType: null }), true);
  assert.equal(isActProduct({ kind: "semi_finished", unit: "л", sellingType: null }), true);
  assert.equal(isActProduct({ kind: "dish", unit: "порция", sellingType: "WHOLE" }), true);
  assert.equal(isActProduct({ kind: "dish", unit: "порция", sellingType: "WEIGHT" }), false);
  assert.equal(isActProduct({ kind: "dish", unit: "кг", sellingType: "WHOLE" }), false);
  assert.equal(isActProduct({ kind: "modifier", unit: "шт", sellingType: null }), false);
});

test("что можно готовить: полуфабрикат и порционное блюдо", () => {
  assert.equal(isCookingProduct({ kind: "ingredient", unit: "кг", sellingType: null }), false);
  assert.equal(isCookingProduct({ kind: "semi_finished", unit: "л", sellingType: null }), true);
  assert.equal(isCookingProduct({ kind: "dish", unit: "порция", sellingType: "WHOLE" }), true);
  assert.equal(isCookingProduct({ kind: "dish", unit: "кг", sellingType: "WEIGHT" }), false);
});
