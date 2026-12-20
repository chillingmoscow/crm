import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CHECK_IN_PHRASES,
  checkInClock,
  checkInGreeting,
  isLate,
  phraseSet,
  pickCheckInPhrase,
  type CheckInResult,
} from "./check-in-text.ts";

const base: CheckInResult = {
  status: "marked",
  time: "17:22",
  name: "Никита",
  gender: "male",
  initials: "НВ",
  avatarUrl: null,
  shift: { start: "17:30", end: "03:00", role: "Мастер", ended: false },
  lateMinutes: 0,
  birthday: false,
};

test("вовремя: «Привет», зелёная плашка, смена с должностью, конфетти", () => {
  const g = checkInGreeting(base, "Фраза");
  assert.equal(g.hello, "Привет, Никита!");
  assert.equal(g.line, "Фраза");
  assert.deepEqual(g.arrival, { text: "Пришёл 17:22 · вовремя", tone: "success" });
  assert.deepEqual(g.shift, { text: "Смена 17:30–03:00 · Мастер", tone: "neutral" });
  assert.equal(g.tone, "success");
  assert.equal(g.celebrate, true);
});

test("опоздание: янтарная плашка с минутами, без конфетти; род — по полу", () => {
  const g = checkInGreeting(
    { ...base, name: "Кристина", gender: "female", time: "13:16", lateMinutes: 16, shift: { start: "13:00", end: "03:00", role: "Менеджер", ended: false } },
    "Фраза",
  );
  assert.deepEqual(g.arrival, { text: "Пришла 13:16 · опоздание 16 мин", tone: "warning" });
  assert.equal(g.shift.text, "Смена 13:00–03:00 · Менеджер");
  assert.equal(g.tone, "warning");
  assert.equal(g.celebrate, false);
  assert.equal(checkInGreeting({ ...base, gender: null, lateMinutes: 3 }, "").arrival.text, "Пришёл(а) 17:22 · опоздание 3 мин");
});

test("опоздание — больше нуля минут после округления, как в зарплате", () => {
  assert.equal(isLate({ lateMinutes: 0 }), false);
  assert.equal(isLate({ lateMinutes: 1 }), true);
  assert.equal(isLate({ lateMinutes: null }), false);
});

test("отметка без смены — нейтрально: без зелёного и конфетти; смена без должности", () => {
  const noShift = { ...base, shift: null, lateMinutes: null };
  const g = checkInGreeting(noShift, "Фраза");
  assert.deepEqual(g.arrival, { text: "Пришёл 17:22", tone: "neutral" });
  assert.deepEqual(g.shift, { text: "Смены в графике нет — управляющий разберётся", tone: "neutral" });
  assert.equal(g.tone, "neutral");
  assert.equal(g.celebrate, false);
  assert.equal(phraseSet(noShift), "noShift");
  assert.equal(
    checkInGreeting({ ...base, shift: { start: "10:00", end: "22:00", role: " ", ended: false } }, "").shift.text,
    "Смена 10:00–22:00",
  );
});

test("повторный ПИН после конца смены: «уже отметился сегодня», смена — «закончилась»", () => {
  const done = { ...base, status: "already" as const, time: "12:03", shift: { start: "12:00", end: "18:00", role: "Мастер", ended: true } };
  const g = checkInGreeting(done, "");
  assert.equal(g.line, "Ты уже отметился сегодня в 12:03");
  assert.equal(g.shift.text, "Смена 12:00–18:00 · закончилась");
  assert.equal(checkInGreeting({ ...done, gender: "female" }, "").line, "Ты уже отметилась сегодня в 12:03");
  assert.equal(checkInGreeting({ ...done, shift: null, lateMinutes: null }, "").line, "Ты уже отметился сегодня в 12:03");
});

test("повторный ПИН: «уже на смене» с родом, без конфетти", () => {
  const already = { ...base, status: "already" as const };
  assert.equal(checkInGreeting(already, "Фраза").line, "Ты уже отметился — на смене с 17:22");
  assert.equal(checkInGreeting({ ...already, gender: "female" }, "").line, "Ты уже отметилась — на смене с 17:22");
  assert.equal(checkInGreeting({ ...already, gender: null }, "").line, "Ты уже на смене с 17:22");
  assert.equal(checkInGreeting(already, "").celebrate, false);
  assert.equal(checkInGreeting(already, "").arrival.text, "Пришёл 17:22 · вовремя");
});

test("без имени — просто «Привет!»", () => {
  assert.equal(checkInGreeting({ ...base, name: "  " }, "").hello, "Привет!");
});

test("фразы: набор по опозданию и полу", () => {
  const all = (fn: (r: () => number) => string) => new Set(Array.from({ length: 200 }, (_, i) => fn(() => i / 200)));
  const maleOnTime = all((r) => pickCheckInPhrase("male", "onTime", null, r));
  const femaleLate = all((r) => pickCheckInPhrase("female", "late", null, r));
  const noneLate = all((r) => pickCheckInPhrase(null, "late", null, r));
  assert.deepEqual(maleOnTime, new Set([...CHECK_IN_PHRASES.onTime.common, ...CHECK_IN_PHRASES.onTime.male]));
  assert.deepEqual(femaleLate, new Set([...CHECK_IN_PHRASES.late.common, ...CHECK_IN_PHRASES.late.female]));
  assert.deepEqual(noneLate, new Set(CHECK_IN_PHRASES.late.common));
  assert.ok(!maleOnTime.has("Пришла вовремя — уважаем"));
  const noShift = all((r) => pickCheckInPhrase("female", "noShift", null, r));
  assert.deepEqual(noShift, new Set(CHECK_IN_PHRASES.noShift.common));
});

test("фразы: подряд одна и та же не выпадает", () => {
  const first = pickCheckInPhrase("male", "onTime", null, () => 0);
  for (let i = 0; i < 20; i++) assert.notEqual(pickCheckInPhrase("male", "onTime", first, () => i / 20), first);
});

test("фразы опоздания без упрёка", () => {
  const late = [...CHECK_IN_PHRASES.late.common, ...CHECK_IN_PHRASES.late.male, ...CHECK_IN_PHRASES.late.female];
  for (const p of late) assert.doesNotMatch(p, /опозд|снова|опять|штраф/i);
  for (const p of CHECK_IN_PHRASES.noShift.common) assert.doesNotMatch(p, /вовремя|опозд/i);
});

test("время отметки — часы заведения", () => {
  assert.equal(checkInClock("2026-11-30T16:52:10.123Z", "Europe/Moscow"), "19:52");
  assert.equal(checkInClock("2026-11-30T21:05:00Z", "Europe/Moscow"), "00:05");
});

test("день рождения: «С днём рождения, Никита!» и конфетти даже с опозданием; повтор — без конфетти", () => {
  const g = checkInGreeting({ ...base, birthday: true, lateMinutes: 10 }, "Фраза");
  assert.equal(g.hello, "С днём рождения, Никита!");
  assert.equal(g.celebrate, true);
  assert.equal(g.birthday, true);
  const again = checkInGreeting({ ...base, status: "already", birthday: true }, "");
  assert.equal(again.hello, "С днём рождения, Никита!");
  assert.equal(again.celebrate, false);
  assert.equal(checkInGreeting({ ...base, name: "", birthday: true }, "").hello, "С днём рождения!");
  assert.equal(checkInGreeting(base, "").birthday, false);
});
