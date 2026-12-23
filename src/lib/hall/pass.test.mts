import { test } from "node:test";
import assert from "node:assert/strict";
import { PASS_LEAD_MIN, passPlates, passStamp, passText, showPassReminder } from "./pass.ts";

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

test("plates: only the reservation's own cars, never the guest card", () => {
  const guest = { cars: ["Х001ХХ99"] };
  assert.deepEqual(passPlates({ cars: ["А123ВС77"], guest } as Parameters<typeof passPlates>[0]), ["А123ВС77"]);
  assert.deepEqual(passPlates({ cars: [], guest } as Parameters<typeof passPlates>[0]), []);
});

test("text", () => {
  assert.equal(passText(["А123ВС77"], false), "Заказать пропуск · А123ВС77");
  assert.equal(passText(["А123ВС77", "В456ОР99"], true), "Пропуск заказан · А123ВС77, В456ОР99");
  assert.equal(passText([], false), "Заказать пропуск");
});

test("stamp: time today, date and time otherwise (venue clock)", () => {
  const mark = { orderedAt: "2026-11-30T18:40:00Z", by: "Аня" }; // 21:40 МСК
  assert.equal(passStamp(mark, new Date("2026-11-30T20:00:00Z"), "Europe/Moscow"), "Аня · 21:40");
  assert.equal(passStamp(mark, new Date("2026-11-30T21:30:00Z"), "Europe/Moscow"), "Аня · 30\u00a0ноя, 21:40"); // уже 1 декабря
  assert.equal(passStamp({ ...mark, by: "" }, new Date("2026-11-30T20:00:00Z"), "Europe/Moscow"), "21:40");
});
