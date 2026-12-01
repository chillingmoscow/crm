import { test } from "node:test";
import assert from "node:assert/strict";

import {
  countTipShown,
  parseTipCounts,
  parseTipLast,
  pickTip,
  STATION_TIPS,
  TIP_FIRST_DELAY_MS,
  TIP_INTERVAL_MS,
  TIP_MAX_SHOWS,
  tipCountsKey,
  tipPlaceOf,
  stationTipFeatures,
  type PickTipInput,
} from "./tips.ts";

const ALL = stationTipFeatures(["metrics", "shift", "reservations", "tasks", "payouts"], ["schedule.review", "payroll.hand_out"]);

const HOUR = 60 * 60 * 1000;
const start = 1_000_000_000_000;
const base: PickTipInput = {
  now: start + TIP_FIRST_DELAY_MS,
  startedAt: start,
  lastShownAt: null,
  counts: {},
  place: "home",
  busy: false,
  features: ALL,
};

test("набор: 6–8 подсказок, id уникальны, тексты по-русски, «резерв», не «бронь»", () => {
  assert.ok(STATION_TIPS.length >= 6 && STATION_TIPS.length <= 8);
  assert.equal(new Set(STATION_TIPS.map((t) => t.id)).size, STATION_TIPS.length);
  for (const t of STATION_TIPS) {
    assert.match(t.text, /[а-яё]/i);
    assert.doesNotMatch(t.text, /брон/i);
  }
  assert.ok(STATION_TIPS.some((t) => t.id === "pin-keyboard"));
});

test("место станции по адресу", () => {
  assert.equal(tipPlaceOf("/station"), "home");
  assert.equal(tipPlaceOf("/crm/hall"), "hall");
  assert.equal(tipPlaceOf("/crm/hall/x"), "hall");
  assert.equal(tipPlaceOf("/crm/halls"), "other");
  assert.equal(tipPlaceOf("/knowledge"), "other");
});

test("первая подсказка — не сразу после открытия станции", () => {
  assert.equal(pickTip({ ...base, now: start + TIP_FIRST_DELAY_MS - 1 }), null);
  assert.ok(pickTip(base));
});

test("не чаще одной в час на станции", () => {
  const now = base.now + 10 * HOUR;
  assert.equal(pickTip({ ...base, now, lastShownAt: now - TIP_INTERVAL_MS + 1 }), null);
  assert.ok(pickTip({ ...base, now, lastShownAt: now - TIP_INTERVAL_MS }));
  // Часы ушли назад — тоже ждём.
  assert.equal(pickTip({ ...base, now, lastShownAt: now + 5 * 60 * 1000 }), null);
});

test("не во время ввода, окна и отметки", () => {
  assert.equal(pickTip({ ...base, busy: true }), null);
});

test("каждую — не больше двух раз одному человеку; реже показанная — первой", () => {
  const home = STATION_TIPS.filter((t) => t.place === "home" || t.place === "any");
  let counts = {};
  const seen: string[] = [];
  for (let i = 0; i < home.length * TIP_MAX_SHOWS + 3; i += 1) {
    const tip = pickTip({ ...base, counts });
    if (!tip) break;
    seen.push(tip.id);
    counts = countTipShown(counts, tip.id);
  }
  assert.equal(seen.length, home.length * TIP_MAX_SHOWS);
  // Первый круг — все по разу, по порядку списка; второй — так же.
  assert.deepEqual(seen.slice(0, home.length), home.map((t) => t.id));
  assert.deepEqual(seen.slice(home.length), home.map((t) => t.id));
  assert.equal(pickTip({ ...base, counts }), null);
});

test("подсказки «Резервов» — только в «Резервах», главной — только на главной", () => {
  const ids = (place: PickTipInput["place"]) => {
    let counts = {};
    const out = new Set<string>();
    for (;;) {
      const tip = pickTip({ ...base, place, counts });
      if (!tip) return out;
      out.add(tip.id);
      counts = countTipShown(counts, tip.id);
    }
  };
  const hall = ids("hall");
  const home = ids("home");
  const other = ids("other");
  for (const t of STATION_TIPS) {
    if (t.place === "hall") assert.ok(hall.has(t.id) && !home.has(t.id) && !other.has(t.id), t.id);
    if (t.place === "home") assert.ok(home.has(t.id) && !hall.has(t.id) && !other.has(t.id), t.id);
    if (t.place === "any") assert.ok(home.has(t.id) && hall.has(t.id) && other.has(t.id), t.id);
  }
});

test("хранилище: битые значения не ломают показ", () => {
  assert.deepEqual(parseTipCounts(null), {});
  assert.deepEqual(parseTipCounts("{"), {});
  assert.deepEqual(parseTipCounts("[1,2]"), {});
  assert.deepEqual(parseTipCounts('{"a":1,"b":"x","c":-1,"d":2.7}'), { a: 1, d: 2 });
  assert.equal(parseTipLast(null), null);
  assert.equal(parseTipLast("abc"), null);
  assert.equal(parseTipLast("1700000000000"), 1_700_000_000_000);
  assert.equal(tipCountsKey("u1"), "ws_tips:u1");
});

test("подсказка про блок или право — только если блок включён и право есть", () => {
  const ids = (features: PickTipInput["features"]) => {
    let counts = {};
    const out = new Set<string>();
    for (;;) {
      const tip = pickTip({ ...base, features, counts });
      if (!tip) return out;
      out.add(tip.id);
      counts = countTipShown(counts, tip.id);
    }
  };
  assert.deepEqual(ALL.slice().sort(), ["block:payouts", "block:tasks", "perm:payroll.hand_out", "perm:schedule.review"]);
  const all = ids(ALL);
  assert.ok(all.has("task-accept") && all.has("payout-hand-out"));
  // Блоки выключены в карточке заведения.
  const noBlocks = ids(stationTipFeatures(["metrics", "shift", "reservations"], ["schedule.review", "payroll.hand_out"]));
  assert.ok(!noBlocks.has("task-accept") && !noBlocks.has("payout-hand-out"));
  assert.ok(noBlocks.has("pin-keyboard"));
  // Блоки есть, прав нет.
  const noPerms = ids(stationTipFeatures(["tasks", "payouts"], []));
  assert.ok(!noPerms.has("task-accept") && !noPerms.has("payout-hand-out"));
  // Только одно из двух.
  const tasksOnly = ids(stationTipFeatures(["tasks", "payouts"], ["schedule.review"]));
  assert.ok(tasksOnly.has("task-accept") && !tasksOnly.has("payout-hand-out"));
});
