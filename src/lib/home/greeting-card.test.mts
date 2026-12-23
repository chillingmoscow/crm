import assert from "node:assert/strict";
import test from "node:test";

import { GREETING_MAX, greetingText } from "./greeting-card.ts";

test("день рождения: имя есть, возраста нет", () => {
  const text = greetingText({ kind: "birthday", name: "Анна Белова", years: 30 });
  assert.match(text, /^🎂 Анна Белова, с днём рождения!/);
  assert.doesNotMatch(text, /30/);
  assert.ok(text.length <= GREETING_MAX);
});

test("годовщина: сколько лет в команде", () => {
  const text = greetingText({ kind: "anniversary", name: "Пётр Орлов", years: 2 });
  assert.match(text.replace(/\u00a0/g, " "), /сегодня 2 года, как ты в нашей команде/);
});
