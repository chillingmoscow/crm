import assert from "node:assert/strict";
import test from "node:test";

import { GREETING_MAX, greetingConflict, greetingNotice, greetingText, lastGreeting } from "./greeting-card.ts";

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

const rows = [
  { created_at: "2026-12-23T12:10:00Z", details: { kind: "anniversary" } },
  { created_at: "2026-12-23T11:05:00Z", details: { kind: "birthday", unconfirmed: true } },
  { created_at: "2026-12-23T08:00:00Z", details: { kind: "birthday" } },
];

test("последняя попытка: своего праздника, по часам заведения", () => {
  assert.deepEqual(lastGreeting(rows, "birthday", "Europe/Moscow"), {
    at: "2026-12-23T11:05:00Z", time: "14:05", unconfirmed: true,
  });
  assert.equal(lastGreeting(rows, "anniversary", "Europe/Moscow")?.unconfirmed, false);
  assert.equal(lastGreeting([{ created_at: "2026-12-23T08:00:00Z", details: null }], "birthday", "Europe/Moscow"), null);
});

test("предупреждение: неподтверждённая отправка не выдаётся за состоявшуюся", () => {
  const last = lastGreeting(rows, "birthday", "Europe/Moscow")!;
  assert.match(greetingNotice(last), /в 14:05, но Telegram не подтвердил/);
  assert.match(greetingNotice({ ...last, unconfirmed: false }), /уже отправили в чат сегодня в 14:05/);
});

test("чужая отправка после открытия окна — отказ, осознанный повтор — нет", () => {
  const last = lastGreeting(rows, "birthday", "Europe/Moscow")!;
  assert.equal(greetingConflict(null, null), null);
  assert.equal(greetingConflict(last, last.at), null);
  assert.match(greetingConflict(last, null)!, /отправили в 14:05/);
  assert.match(greetingConflict(last, "2026-12-23T08:00:00Z")!, /не ушло/);
});
