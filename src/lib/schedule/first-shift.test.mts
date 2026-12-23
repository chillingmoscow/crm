import assert from "node:assert/strict";
import { test } from "node:test";
import { firstShiftIds, firstShiftLabel, newcomerIds, type PublishedShift } from "./first-shift.ts";

const today = "2026-12-23";
const timezone = "Europe/Moscow";
const shift = (id: string, personId: string, startsAt: string): PublishedShift => ({ id, personId, startsAt });
const run = (shifts: PublishedShift[], employment: [string, string | null][]) =>
  firstShiftIds({ shifts, employment: new Map(employment), today, timezone });

test("первая опубликованная смена нового человека отмечается", () => {
  assert.deepEqual(
    run([shift("b", "nika", "2026-12-24T11:00:00Z"), shift("a", "nika", "2026-12-23T11:00:00Z")], [["nika", "2026-12-21"]]),
    ["a"],
  );
});

test("смена раньше уже была: вторая не отмечается", () => {
  assert.deepEqual(
    run([shift("a", "nika", "2026-12-20T11:00:00Z"), shift("b", "nika", "2026-12-23T11:00:00Z")], [["nika", "2026-12-19"]]),
    [],
  );
});

test("старожил без истории в графике новичком не становится", () => {
  assert.deepEqual(run([shift("a", "egor", "2026-12-23T11:00:00Z")], [["egor", "2024-05-01"]]), []);
});

test("дата трудоустройства неизвестна — не отмечаем", () => {
  assert.deepEqual(run([shift("a", "egor", "2026-12-23T11:00:00Z")], [["egor", null]]), []);
  assert.deepEqual(run([shift("a", "egor", "2026-12-23T11:00:00Z")], []), []);
});

test("первая смена впереди: видна заранее, месяц считается до неё", () => {
  assert.deepEqual(run([shift("a", "nika", "2026-12-26T11:00:00Z")], [["nika", "2026-12-26"]]), ["a"]);
  // Трудоустройство 23 ноября, первая смена 24 декабря — прошёл 31 день.
  assert.deepEqual(run([shift("a", "nika", "2026-12-24T11:00:00Z")], [["nika", "2026-11-23"]]), []);
});

test("день смены — по часам заведения", () => {
  // 22 декабря 22:30 UTC — уже 23 декабря в Москве.
  assert.deepEqual(run([shift("a", "nika", "2026-12-22T22:30:00Z")], [["nika", "2026-12-22"]]), ["a"]);
  assert.deepEqual(run([shift("a", "nika", "2026-12-22T19:00:00Z")], [["nika", "2026-12-22"]]), []);
});

test("проверяем только недавно трудоустроенных", () => {
  assert.deepEqual(
    newcomerIds(new Map([["a", "2026-11-23"], ["b", "2026-11-22"], ["c", null], ["d", "2027-01-10"]]), today),
    ["a", "d"],
  );
});

test("подпись «Сегодня» — по рабочему дню, а не по календарю", () => {
  const label = (startsAt: string, now: string) =>
    firstShiftLabel({ startsAt, now: new Date(now), timezone, dayStartHour: 9 });
  // Смена началась 23 декабря в 19:00, сейчас 24-е, 01:30: она ещё идёт.
  assert.equal(label("2026-12-23T16:00:00Z", "2026-12-23T22:30:00Z"), "Сегодня первая смена");
  // Смена 24-го в 14:00 в ту же ночь — ещё впереди, а с девяти утра — сегодня.
  assert.equal(label("2026-12-24T11:00:00Z", "2026-12-23T22:30:00Z"), "Первая смена");
  assert.equal(label("2026-12-24T11:00:00Z", "2026-12-24T06:00:00Z"), "Сегодня первая смена");
});
