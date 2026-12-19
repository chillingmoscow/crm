import { test } from "node:test";
import assert from "node:assert/strict";
import { reopenQuestion, statusChoices } from "./status-choices.ts";

const ctx = { isToday: true, isPast: false, nowMin: 1200, canManage: true, canCancel: true };
const row = (over: Record<string, unknown> = {}) => ({ state: "booked", channel: "call", startMin: 1180, ...over }) as never;
const states = (r: never, c = ctx) => statusChoices(r, c).map((x) => `${x.state}:${x.step ?? "-"}`);

test("ждём: пришли, не пришли (после начала), отменён", () => {
  assert.deepEqual(states(row()), ["booked:-", "seated:arrive", "no_show:no_show", "cancelled:cancel"]);
  assert.deepEqual(states(row({ startMin: 1300 })), ["booked:-", "seated:arrive", "cancelled:cancel"]);
  // Будущий день: только отмена.
  assert.deepEqual(states(row(), { ...ctx, isToday: false }), ["booked:-", "cancelled:cancel"]);
});

test("сидят: назад в «Ждём» и «Ушли»; посадка без резерва и приход по кассе — без шага назад", () => {
  assert.deepEqual(states(row({ state: "seated" })), ["booked:reopen", "seated:-", "finished:finish"]);
  assert.deepEqual(states(row({ state: "seated", channel: "walk_in" })), ["seated:-", "finished:finish"]);
  assert.deepEqual(states(row({ state: "seated", cash: { kind: "arrival", untouched: true, guestsUnknown: false } })), ["seated:-", "finished:finish"]);
});

test("ушли → сидят только сегодня; отмена и неявка → ждём с правом отмены", () => {
  assert.deepEqual(states(row({ state: "finished" })), ["seated:reopen", "finished:-"]);
  assert.deepEqual(states(row({ state: "finished" }), { ...ctx, isToday: false }), []);
  assert.deepEqual(states(row({ state: "cancelled" })), ["booked:reopen", "cancelled:-"]);
  assert.deepEqual(states(row({ state: "no_show" }), { ...ctx, canCancel: false }), []);
});

test("прошедший день, гости прошлого дня, без прав — только бейдж", () => {
  assert.deepEqual(states(row(), { ...ctx, isPast: true }), []);
  assert.deepEqual(states(row({ state: "seated", carriedFrom: "2026-12-19" })), []);
  assert.deepEqual(states(row(), { ...ctx, canManage: false }), []);
});

test("вопросы шага назад", () => {
  assert.equal(reopenQuestion("seated", ["4"]).description, "Резерв снова будет ждать гостей, стол 4 останется за ним. Отметка прихода и опоздание сотрутся.");
  assert.equal(reopenQuestion("finished", ["4"]).confirmLabel, "Вернуть за стол");
  assert.equal(reopenQuestion("no_show", ["4"]).title, "Снять отметку «Не пришли»?");
});
