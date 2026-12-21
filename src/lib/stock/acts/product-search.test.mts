import { test } from "node:test";
import assert from "node:assert/strict";
import {
  COOKING_PRODUCT_KINDS,
  PRODUCT_KIND_LABEL,
  WRITEOFF_PRODUCT_KINDS,
  productSearchFilter,
  productSearchPattern,
  productSearchWords,
  rankProducts,
} from "./product-search.ts";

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

test("списать можно всё, приготовить — полуфабрикат и блюдо; у каждого вида есть подпись", () => {
  assert.deepEqual([...WRITEOFF_PRODUCT_KINDS], ["ingredient", "semi_finished", "dish", "modifier"]);
  assert.deepEqual([...COOKING_PRODUCT_KINDS], ["semi_finished", "dish"]);
  for (const kind of WRITEOFF_PRODUCT_KINDS) assert.ok(PRODUCT_KIND_LABEL[kind], kind);
});

test("порядок выдачи: сначала начинающиеся с запроса, модификаторы — последними", () => {
  const rows = [
    { name: "Аперитив / Сироп", kind: "ingredient" },
    { name: "Сироп / Мёд", kind: "modifier" },
    { name: "Сироп / Мята", kind: "dish" },
    { name: "Сироп / Анис", kind: "semi_finished" },
  ];
  assert.deepEqual(
    rankProducts(rows, " СИРОП ").map((r) => r.kind),
    ["semi_finished", "dish", "ingredient", "modifier"],
  );
  assert.equal(rankProducts([{ name: "Чай", kind: "dish" }, { name: "Мёд", kind: "dish" }], "мед")[0].name, "Мёд");
});
