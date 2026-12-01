import assert from "node:assert/strict";
import test from "node:test";
import { normalizeHallIds, parseHallCalendarMode, parseHallColumns, parseHallIds, toggleHallId } from "./view-prefs.ts";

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

test("calendar mode from cookie: week by default", () => {
  assert.equal(parseHallCalendarMode("month"), "month");
  assert.equal(parseHallCalendarMode("week"), "week");
  assert.equal(parseHallCalendarMode(undefined), "week");
  assert.equal(parseHallCalendarMode("year"), "week");
});
