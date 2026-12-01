import { test } from "node:test";
import assert from "node:assert/strict";
import { eventTermsInput, isEvent, MAX_PARTY_EVENT, MAX_PARTY_SINGLE } from "./event.ts";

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

test("«Условия» из формы: пусто — null, суммы с пробелами, неверная сумма — null", () => {
  assert.deepEqual(eventTermsInput({ deposit: "", prepayment: "10 000", note: " " }), { deposit: null, prepayment: 10000, note: null });
  assert.deepEqual(eventTermsInput({ deposit: "30 000,50", prepayment: "0", note: " Банкет " }), { deposit: 30000.5, prepayment: 0, note: "Банкет" });
  assert.equal(eventTermsInput({ deposit: "абв", prepayment: "", note: "" }), null);
  assert.equal(eventTermsInput({ deposit: "", prepayment: "1000000000", note: "" }), null);
  assert.equal(eventTermsInput({ deposit: "", prepayment: "1.234", note: "" }), null);
});
