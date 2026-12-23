import assert from "node:assert/strict";
import test from "node:test";
import { amountText, formSections } from "./form-groups.ts";

const groups = [
  { id: "k", name: "Кухня", path: "Кухня" },
  { id: "v", name: "Овощи / зелень", path: "Кухня / Овощи / зелень" },
  { id: "b", name: "Бар", path: "Бар" },
];

test("formSections: порядок дерева, порядок внутри, пустых категорий нет", () => {
  const items = [
    { id: 1, groupId: "b" },
    { id: 2, groupId: "v" },
    { id: 3, groupId: "v" },
  ];
  const sections = formSections(items, groups);
  assert.deepEqual(
    sections.map((s) => [s.parent, s.title, s.items.map((i) => i.id)]),
    [
      ["Кухня", "Овощи / зелень", [2, 3]],
      [null, "Бар", [1]],
    ],
  );
});

test("formSections: без категории и с незнакомой — в конце одним разделом", () => {
  const sections = formSections([{ groupId: null }, { groupId: "x" }, { groupId: "k" }], groups);
  assert.deepEqual(sections.map((s) => [s.title, s.items.length]), [["Кухня", 1], ["Без категории", 2]]);
});

test("amountText: точка становится запятой", () => {
  assert.equal(amountText("1.5"), "1,5");
  assert.equal(amountText("12"), "12");
  assert.equal(amountText("0,25"), "0,25");
});
