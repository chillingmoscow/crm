import { test } from "node:test";
import assert from "node:assert/strict";
import { isEvent, MAX_PARTY_EVENT, MAX_PARTY_SINGLE } from "./event.ts";

test("мероприятие — резерв на 2+ стола, не посадка без резерва", () => {
  assert.equal(isEvent({ channel: "call", tableIds: ["a", "b"] }), true);
  assert.equal(isEvent({ channel: "walk_in", tableIds: ["a", "b"] }), false);
  assert.equal(isEvent({ channel: "call", tableIds: ["a"] }), false);
  assert.equal(isEvent({ channel: "telegram", tableIds: [] }), false);
});

test("верх числа гостей: 60 на стол, 500 у мероприятия (как в базе, миграция 481)", () => {
  assert.equal(MAX_PARTY_SINGLE, 60);
  assert.equal(MAX_PARTY_EVENT, 500);
});
