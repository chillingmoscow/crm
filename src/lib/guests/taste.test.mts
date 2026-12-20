import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TASTE_IGNORE,
  TASTE_NONE,
  moveTasteCategory,
  parseTasteConfig,
  removeTasteCategory,
  setTasteGroupValue,
  tasteAfterSave,
  tasteCategoryError,
  tasteConfigValid,
  tasteConflict,
  tasteDirty,
  tasteGroupValue,
  tasteGroupsByParent,
  tasteSavePayload,
  tasteUnassigned,
} from "./taste.ts";

const C1 = "11111111-1111-4111-8111-111111111111";
const C2 = "22222222-2222-4222-8222-222222222222";
const G1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const G2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const G3 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const G4 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

const raw = {
  categories: [
    { id: C2, name: "Кальян", sort: 1 },
    { id: C1, name: " Чай ", sort: 0 },
    { id: "не uuid", name: "Мусор", sort: 2 },
    { id: "33333333-3333-4333-8333-333333333333", name: "  ", sort: 3 },
  ],
  groups: [
    { id: G1, name: "Улуны", parent: "Чай", dishes: 4, categoryId: C1, ignored: false },
    { id: G2, name: "Депозит", parent: null, dishes: 1, categoryId: null, ignored: true },
    { id: G3, name: "Классика", parent: "Кальяны", dishes: 3, categoryId: null, ignored: false },
    // Категории нет в списке — группа без категории.
    { id: G4, name: "Пицца", parent: null, dishes: 2, categoryId: "44444444-4444-4444-8444-444444444444", ignored: false },
    { id: "x", name: "Кривая" },
    "мусор",
  ],
  unassigned: 2,
  version: 7,
};

test("parseTasteConfig: категории по порядку, кривые пропускаются, неизвестная категория — без категории", () => {
  const c = parseTasteConfig(raw);
  assert.deepEqual(c.categories, [{ id: C1, name: "Чай" }, { id: C2, name: "Кальян" }]);
  assert.equal(c.groups.length, 4);
  assert.equal(c.groups[3].categoryId, null);
  assert.equal(c.groups[1].ignored, true);
  assert.equal(c.version, 7);
  assert.equal(tasteUnassigned(c.groups), 2);
  assert.deepEqual(parseTasteConfig(null), { categories: [], groups: [], version: 0 });
});

test("tasteGroupsByParent: сначала верхний уровень, дальше родители по алфавиту", () => {
  const c = parseTasteConfig(raw);
  assert.deepEqual(
    tasteGroupsByParent(c.groups).map((s) => [s.parent, s.groups.map((g) => g.name)]),
    [[null, ["Депозит", "Пицца"]], ["Кальяны", ["Классика"]], ["Чай", ["Улуны"]]],
  );
});

test("выбор у группы: категория, «не считать заказом», «—»", () => {
  let c = parseTasteConfig(raw);
  assert.equal(tasteGroupValue(c.groups[0]), C1);
  assert.equal(tasteGroupValue(c.groups[1]), TASTE_IGNORE);
  assert.equal(tasteGroupValue(c.groups[2]), TASTE_NONE);
  c = setTasteGroupValue(c, G3, C2);
  assert.deepEqual([c.groups[2].categoryId, c.groups[2].ignored], [C2, false]);
  c = setTasteGroupValue(c, G3, TASTE_IGNORE);
  assert.deepEqual([c.groups[2].categoryId, c.groups[2].ignored], [null, true]);
  c = setTasteGroupValue(c, G3, TASTE_NONE);
  assert.deepEqual([c.groups[2].categoryId, c.groups[2].ignored], [null, false]);
});

test("удаление категории оставляет её группы без категории; порядок — вверх и вниз", () => {
  const c = parseTasteConfig(raw);
  const r = removeTasteCategory(c, C1);
  assert.deepEqual(r.categories.map((x) => x.id), [C2]);
  assert.equal(r.groups[0].categoryId, null);
  assert.equal(tasteUnassigned(r.groups), 3);
  assert.deepEqual(moveTasteCategory(c, 0, 1).categories.map((x) => x.id), [C2, C1]);
  assert.equal(moveTasteCategory(c, 0, -1), c);
  assert.equal(moveTasteCategory(c, 1, 1), c);
});

test("проверка названий: пусто, длинно, одинаково без учёта регистра", () => {
  const cats = [{ id: C1, name: "Чай" }, { id: C2, name: " чай" }];
  assert.equal(tasteCategoryError(cats, 1), "Такая категория уже есть");
  assert.equal(tasteCategoryError([{ id: C1, name: "  " }], 0), "Назовите категорию");
  assert.equal(tasteCategoryError([{ id: C1, name: "я".repeat(61) }], 0), "Не длиннее 60 знаков");
  assert.equal(tasteConfigValid({ categories: cats }), false);
  assert.equal(tasteConfigValid({ categories: [{ id: C1, name: "Чай" }] }), true);
  const many = Array.from({ length: 31 }, (_, i) => ({ id: `${i}`, name: `К${i}` }));
  assert.equal(tasteConfigValid({ categories: many }), false);
});

test("тело сохранения: только отнесённые группы, имена без пробелов; изменения — по нему", () => {
  const c = parseTasteConfig(raw);
  assert.deepEqual(tasteSavePayload(c), {
    categories: [{ id: C1, name: "Чай" }, { id: C2, name: "Кальян" }],
    groups: [
      { id: G1, categoryId: C1, ignored: false },
      { id: G2, categoryId: null, ignored: true },
    ],
  });
  assert.equal(tasteDirty(c, c), false);
  assert.equal(tasteDirty(c, { ...c, categories: [{ id: C1, name: "Чай " }, c.categories[1]] }), false);
  assert.equal(tasteDirty(c, moveTasteCategory(c, 0, 1)), true);
  assert.equal(tasteDirty(c, setTasteGroupValue(c, G3, C2)), true);
  assert.equal(tasteDirty(null, c), false);
});

test("конфликт версии — по тексту базы; после сохранения без перечитывания — черновик с новой версией", () => {
  assert.equal(tasteConflict("Настройки изменились, обновите страницу"), true);
  assert.equal(tasteConflict("Проверьте вкусовые категории"), false);
  const c = parseTasteConfig(raw);
  const draft = setTasteGroupValue({ ...c, categories: [{ id: C1, name: " Чай " }, c.categories[1]] }, G3, C2);
  const saved = tasteAfterSave(draft, 8);
  assert.equal(saved.version, 8);
  assert.equal(saved.categories[0].name, "Чай");
  assert.equal(tasteDirty(saved, draft), false);
});
