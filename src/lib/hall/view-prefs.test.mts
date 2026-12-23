import assert from "node:assert/strict";
import test from "node:test";
import { hallColumnsFit, hallGridColumns, normalizeHallIds, parseHallColumns, parseHallIds, toggleHallId } from "./view-prefs.ts";

const halls = [{ id: "a" }, { id: "b" }, { id: "c" }];

test("columns: only the offered values, otherwise auto", () => {
  assert.equal(parseHallColumns("4"), 4);
  assert.equal(parseHallColumns("2"), null);
  assert.equal(parseHallColumns(undefined), null);
  assert.equal(parseHallColumns("abc"), null);
});

test("hall ids: parse, drop unknown, all chosen means all halls", () => {
  assert.deepEqual(parseHallIds("a, b,a"), ["a", "b"]);
  assert.equal(parseHallIds(""), null);
  assert.deepEqual(normalizeHallIds(["b", "a", "gone"], halls), ["a", "b"]);
  assert.equal(normalizeHallIds(["gone"], halls), null);
  assert.equal(normalizeHallIds(["a", "b", "c"], halls), null);
});

test("toggle hall: from all, off and on again, never leaves none", () => {
  const ab = toggleHallId(null, "c", halls);
  assert.deepEqual(ab, ["a", "b"]);
  const a = toggleHallId(ab, "b", halls);
  assert.deepEqual(a, ["a"]);
  assert.deepEqual(toggleHallId(a, "a", halls), ["a"]);
  assert.equal(toggleHallId(ab, "c", halls), null);
});


test("columns fit: one on a phone, two on an upright tablet next to the open menu", () => {
  assert.equal(hallColumnsFit(343), 1); // телефон 375
  assert.equal(hallColumnsFit(398), 1); // телефон 430
  assert.equal(hallColumnsFit(460), 2); // планшет 768 с открытым меню
  assert.equal(hallColumnsFit(526), 2); // планшет 834
  assert.equal(hallColumnsFit(932), 3);
  assert.equal(hallColumnsFit(1248), 4);
  assert.match(hallGridColumns(null), /clamp\(212px, 50% - 9px, 340px\)/);
  assert.match(hallGridColumns(4), /clamp\(212px, 50% - 9px, 300px\).*\/ 4\)/);
});
