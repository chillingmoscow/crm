import assert from "node:assert/strict";
import test from "node:test";

import { planTelegramLink, relinkWarning, telegramFieldNote, TELEGRAM_TRIAL_OTHER } from "./link.ts";

const plan = (over: Partial<Parameters<typeof planTelegramLink>[0]> = {}) =>
  planTelegramLink({ next: "200", current: null, nextTakenBy: [], currentTakenBy: [], userId: "me", ...over });

test("новый ID записываем, убирать некого", () => {
  assert.deepEqual(plan(), { write: true, removeOld: null, oldStays: null });
  assert.deepEqual(plan({ current: "  " }), { write: true, removeOld: null, oldStays: null });
});

test("тот же ID — писать нечего", () => {
  assert.deepEqual(plan({ current: "200" }), { write: false, removeOld: null, oldStays: null });
});

test("другой ID — прежний аккаунт убираем из чатов", () => {
  assert.deepEqual(plan({ current: "100" }), { write: true, removeOld: "100", oldStays: null });
});

test("ID занят другим сотрудником — отказ, даже если он уже записан у меня", () => {
  const error = { error: "Этот Telegram уже подключён у другого сотрудника" };
  assert.deepEqual(plan({ nextTakenBy: ["colleague"] }), error);
  assert.deepEqual(plan({ current: "200", nextTakenBy: ["me", "colleague"] }), error);
});

test("собственная запись занятостью не считается", () => {
  assert.deepEqual(plan({ current: "100", nextTakenBy: ["me"], currentTakenBy: ["me"] }), { write: true, removeOld: "100", oldStays: null });
});

test("прежний ID записан ещё и у коллеги — его из чатов не убираем", () => {
  assert.deepEqual(plan({ current: "100", currentTakenBy: ["me", "colleague"] }), { write: true, removeOld: null, oldStays: "shared" });
});

test("прежнее значение не числовой ID — исключать некого", () => {
  assert.deepEqual(plan({ current: "@nickname" }), { write: true, removeOld: null, oldStays: "not_numeric" });
});

test("предупреждение после смены: всё убрано — его нет", () => {
  assert.equal(relinkWarning({ old: "100", oldStays: null, chatsFailed: false, linksFailed: false }), null);
  assert.equal(relinkWarning({ old: null, oldStays: null, chatsFailed: false, linksFailed: false }), null);
});

test("неотменённые ссылки и неубранный аккаунт называются по отдельности и вместе", () => {
  const links = relinkWarning({ old: "100", oldStays: null, chatsFailed: false, linksFailed: true });
  assert.match(links!, /ссылки.*не отменены/);
  assert.doesNotMatch(links!, /убран не из всех/);
  const both = relinkWarning({ old: "100", oldStays: null, chatsFailed: true, linksFailed: true });
  assert.match(both!, /ID 100\) убран не из всех/);
  assert.match(both!, /ссылки.*не отменены/);
});

test("прежний аккаунт не убирали — человек узнаёт, что он остался в чатах", () => {
  for (const oldStays of ["shared", "not_numeric"] as const) {
    const text = relinkWarning({ old: "100", oldStays, chatsFailed: false, linksFailed: false });
    assert.match(text!, /остался в рабочих чатах/, oldStays);
    assert.match(text!, /управляющему/, oldStays);
  }
});

test("вписанный ID отброшен — сообщаем; прежнее значение или его отсутствие — нет", () => {
  assert.match(telegramFieldNote("200", "100")!, /кнопкой/);
  assert.match(telegramFieldNote("200", null)!, /кнопкой/);
  assert.match(telegramFieldNote("", "100")!, /кнопкой/);
  assert.equal(telegramFieldNote(" 100 ", "100"), null);
  assert.equal(telegramFieldNote("", null), null);
  assert.equal(telegramFieldNote(null, " "), null);
});

test("пробный вход: тот же аккаунт засчитан и ничего не меняет, другой — отказ", () => {
  assert.deepEqual(plan({ trial: true, current: "200", currentTakenBy: ["me"], nextTakenBy: ["me"] }), {
    write: false,
    removeOld: null,
    oldStays: null,
  });
  assert.deepEqual(plan({ trial: true, current: "100" }), { error: TELEGRAM_TRIAL_OTHER });
  assert.deepEqual(plan({ trial: true }), { write: true, removeOld: null, oldStays: null });
});
