import assert from "node:assert/strict";
import { test } from "node:test";
import { compareEmployeeNames, sortEmployees } from "./employee-order.ts";

test("действующие сверху, бывшие снизу, внутри — по алфавиту", () => {
  const sorted = sortEmployees([
    { name: "Яна", active: false },
    { name: "Борис", active: true },
    { name: "Алла", active: false },
    { name: "Виктор", active: true },
  ]);
  assert.deepEqual(
    sorted.map((e) => e.name),
    ["Борис", "Виктор", "Алла", "Яна"],
  );
});

test("без признака человек считается действующим", () => {
  const sorted = sortEmployees([{ name: "Ян", active: false }, { name: "Эва" }]);
  assert.deepEqual(
    sorted.map((e) => e.name),
    ["Эва", "Ян"],
  );
});

test("«ё» стоит рядом с «е», регистр и пробелы по краям не важны", () => {
  assert.ok(compareEmployeeNames("Ёлкин", "Жуков") < 0);
  assert.ok(compareEmployeeNames("  алла", "Борис") < 0);
  assert.equal(compareEmployeeNames("Ольга", "ольга"), 0);
});

test("исходный список не меняется", () => {
  const source = [{ name: "Б" }, { name: "А" }];
  sortEmployees(source);
  assert.deepEqual(
    source.map((e) => e.name),
    ["Б", "А"],
  );
});
