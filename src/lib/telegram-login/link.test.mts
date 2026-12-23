import assert from "node:assert/strict";
import test from "node:test";

import { planTelegramLink } from "./link.ts";

const plan = (over: Partial<Parameters<typeof planTelegramLink>[0]> = {}) =>
  planTelegramLink({ next: "200", current: null, nextTakenBy: [], currentTakenBy: [], userId: "me", ...over });

test("новый ID записываем, убирать некого", () => {
  assert.deepEqual(plan(), { write: true, removeOld: null });
  assert.deepEqual(plan({ current: "  " }), { write: true, removeOld: null });
});

test("тот же ID — писать нечего", () => {
  assert.deepEqual(plan({ current: "200" }), { write: false, removeOld: null });
});

test("другой ID — прежний аккаунт убираем из чатов", () => {
  assert.deepEqual(plan({ current: "100" }), { write: true, removeOld: "100" });
});

test("ID занят другим сотрудником — отказ, даже если он уже записан у меня", () => {
  const error = { error: "Этот Telegram уже подключён у другого сотрудника" };
  assert.deepEqual(plan({ nextTakenBy: ["colleague"] }), error);
  assert.deepEqual(plan({ current: "200", nextTakenBy: ["me", "colleague"] }), error);
});

test("собственная запись занятостью не считается", () => {
  assert.deepEqual(plan({ current: "100", nextTakenBy: ["me"], currentTakenBy: ["me"] }), { write: true, removeOld: "100" });
});

test("прежний ID записан ещё и у коллеги — его из чатов не убираем", () => {
  assert.deepEqual(plan({ current: "100", currentTakenBy: ["me", "colleague"] }), { write: true, removeOld: null });
});

test("прежнее значение не числовой ID — исключать некого", () => {
  assert.deepEqual(plan({ current: "@nickname" }), { write: true, removeOld: null });
});
