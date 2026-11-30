import assert from "node:assert/strict";
import { test } from "node:test";

import { checkInClock, checkInMessage } from "./check-in-text.ts";

test("отмечено: род по полу", () => {
  assert.equal(checkInMessage({ status: "marked", time: "19:52", name: "Иван", gender: "male" }), "Отмечено, 19:52, Иван");
  assert.equal(checkInMessage({ status: "marked", time: "19:52", name: "Анна", gender: "female" }), "Отмечена, 19:52, Анна");
});

test("отмечено: пол не указан — «Отмечено»", () => {
  assert.equal(checkInMessage({ status: "marked", time: "08:05", name: "Саша", gender: null }), "Отмечено, 08:05, Саша");
  assert.equal(checkInMessage({ status: "marked", time: "08:05", name: "Саша", gender: "other" }), "Отмечено, 08:05, Саша");
});

test("отмечено без имени — без хвоста", () => {
  assert.equal(checkInMessage({ status: "marked", time: "19:52", name: "  ", gender: "female" }), "Отмечена, 19:52");
});

test("уже отметились", () => {
  assert.equal(checkInMessage({ status: "already", time: "19:52", name: "Иван", gender: "male" }), "Вы уже отметились в 19:52");
});

test("время отметки — часы заведения", () => {
  assert.equal(checkInClock("2026-11-30T16:52:10.123Z", "Europe/Moscow"), "19:52");
  assert.equal(checkInClock("2026-11-30T21:05:00Z", "Europe/Moscow"), "00:05");
});
