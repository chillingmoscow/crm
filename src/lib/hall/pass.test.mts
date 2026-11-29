import { test } from "node:test";
import assert from "node:assert/strict";
import { PASS_LEAD_MIN, passPlates, passText, showPassReminder } from "./pass.ts";

const r = (extra: Partial<Parameters<typeof showPassReminder>[0]> = {}) => ({
  state: "booked" as const, startMin: 1230, needsPass: true, pass: null, ...extra,
});

test("lead is 10 minutes", () => {
  assert.equal(PASS_LEAD_MIN, 10);
});

test("reminder appears 10 minutes before the start and stays while guests are late", () => {
  assert.equal(showPassReminder(r(), 1219, true), false);
  assert.equal(showPassReminder(r(), 1220, true), true);
  assert.equal(showPassReminder(r(), 1230, true), true);
  assert.equal(showPassReminder(r(), 1265, true), true);
});

test("no cars, other day or guests arrived — no reminder", () => {
  assert.equal(showPassReminder(r({ needsPass: false }), 1225, true), false);
  assert.equal(showPassReminder(r(), 1225, false), false);
  assert.equal(showPassReminder(r({ state: "seated" }), 1225, true), false);
  assert.equal(showPassReminder(r({ state: "seated", pass: { orderedAt: "x", by: "Аня" } }), 1225, true), false);
  assert.equal(showPassReminder(r({ state: "no_show" }), 1300, true), false);
});

test("mark set earlier is visible before the window", () => {
  assert.equal(showPassReminder(r({ pass: { orderedAt: "x", by: "Аня" } }), 1100, true), true);
});

test("plates: reservation cars first, then guest cars", () => {
  assert.deepEqual(passPlates({ cars: ["А123ВС77"], guest: { cars: ["Х001ХХ99"] } }), ["А123ВС77"]);
  assert.deepEqual(passPlates({ cars: [], guest: { cars: ["Х001ХХ99"] } }), ["Х001ХХ99"]);
  assert.deepEqual(passPlates({ cars: [], guest: null }), []);
});

test("text", () => {
  assert.equal(passText(["А123ВС77"], false), "Заказать пропуск: А123ВС77");
  assert.equal(passText(["А123ВС77", "В456ОР99"], true), "Пропуск заказан: А123ВС77, В456ОР99");
  assert.equal(passText([], false), "Заказать пропуск");
});
