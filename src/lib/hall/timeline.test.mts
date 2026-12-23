import { test } from "node:test";
import assert from "node:assert/strict";
import { barBox, barLanes, minuteAtX, openScrollLeft, pct, rangeHours, slotAt, tableBars, timelineRange } from "./timeline.ts";
import { fitsTable } from "./status.ts";
import type { HallReservation, HallTable } from "./types.ts";

const table = (id = "t1", extra: Partial<HallTable> = {}): HallTable => ({
  id, hallId: "h", code: id, name: id, comfortGuests: 4, maxGuests: 4, seatingNote: null, description: null, console: null,
  isVip: false, vipHourPrice: null, sortOrder: 0, closedToday: false, archived: false, ...extra,
});
const res = (extra: Partial<HallReservation> = {}): HallReservation => ({
  id: "r", revision: 1, tableIds: ["t1"], guestId: null, startMin: 1230, durationMin: 120,
  partySize: 2, state: "booked", confirmed: true, arrivedMin: null, finishedMin: null,
  channel: "call", ...extra,
});
const RANGE = { from: 840, to: 1620 }; // 14:00–03:00

test("range: 14:00–03:00 by default, wider for data, clamped to the business day", () => {
  assert.deepEqual(timelineRange([], 1000, 6, true), RANGE);
  // Бронь 03:00–05:00 растягивает ось вправо.
  assert.deepEqual(timelineRange([res({ startMin: 1620, durationMin: 120 })], 1000, 6, true), { from: 840, to: 1740 });
  // Утренняя бронь — влево, но не раньше начала рабочего дня (06:00).
  assert.deepEqual(timelineRange([res({ startMin: 300, durationMin: 120 })], 1000, 6, true).from, 360);
  // Сегодня «сейчас» 12:10 — ось с 12:00; у другого дня «сейчас» не влияет.
  assert.equal(timelineRange([], 730, 6, true).from, 720);
  assert.equal(timelineRange([], 730, 6, false).from, 840);
});

test("range: seated overstay stretches only today", () => {
  const seated = res({ state: "seated", startMin: 1500, arrivedMin: 1500, durationMin: 120 }); // до 03:00
  assert.equal(timelineRange([seated], 1650, 6, true).to, 1680);
  assert.equal(timelineRange([seated], 1650, 6, false).to, 1620);
});

test("rangeHours skips the right edge", () => {
  const hours = rangeHours(RANGE);
  assert.equal(hours.length, 13);
  assert.equal(hours[0], 840);
  assert.equal(hours.at(-1), 1560);
});

test("pct and minuteAtX are inverse and clamped", () => {
  assert.equal(pct(840, RANGE), 0);
  assert.equal(pct(1620, RANGE), 100);
  assert.equal(pct(1230, RANGE), 50);
  assert.equal(pct(600, RANGE), 0);
  assert.equal(pct(2000, RANGE), 100);
  assert.equal(minuteAtX(500, 1000, RANGE), 1230);
  assert.equal(minuteAtX(-5, 1000, RANGE), 840);
  assert.equal(minuteAtX(1200, 1000, RANGE), 1620);
});

test("bars: kinds by status, cancelled and no-show are not drawn", () => {
  const rs = [
    res({ id: "booked", startMin: 1300 }),
    res({ id: "late", startMin: 1200 }), // now 1215 → опаздывают 15 мин
    res({ id: "seated", state: "seated", startMin: 1080, arrivedMin: 1085, durationMin: 60 }),
    res({ id: "done", state: "finished", startMin: 900, arrivedMin: 905, finishedMin: 1010 }),
    res({ id: "cancel", state: "cancelled", startMin: 1400 }),
    res({ id: "noshow", state: "no_show", startMin: 1000 }),
    res({ id: "other", tableIds: ["t2"] }),
  ];
  const bars = tableBars(table(), rs, 1215, true);
  assert.deepEqual(bars.map((b) => [b.r.id, b.kind]), [
    ["done", "done"], ["seated", "seated"], ["late", "late"], ["booked", "booked"],
  ]);
  const done = bars[0];
  assert.deepEqual([done.from, done.to], [905, 1010]);
});

test("bars: other day has no lateness and no overstay", () => {
  const rs = [
    res({ id: "late", startMin: 1200 }),
    res({ id: "seated", state: "seated", startMin: 1080, arrivedMin: 1085, durationMin: 60 }),
  ];
  const bars = tableBars(table(), rs, 1215, false);
  assert.deepEqual(bars.map((b) => b.kind), ["seated", "booked"]);
  assert.equal(bars[0].to, 1140);
  assert.equal(bars[0].overFrom, null);
});

test("bars: overstaying seated runs to now with hatched tail", () => {
  const r = res({ state: "seated", startMin: 1080, arrivedMin: 1080, durationMin: 120 }); // конец 1200
  const [bar] = tableBars(table(), [r], 1260, true);
  assert.deepEqual([bar.from, bar.to, bar.overFrom], [1080, 1260, 1200]);
  const box = barBox(bar, RANGE);
  assert.ok(Math.abs(box.over - (60 / 180) * 100) < 1e-9);
  assert.ok(Math.abs(box.width - (180 / 780) * 100) < 1e-9);
});

test("bars: a booking on two tables is drawn on each of them", () => {
  const r = res({ tableIds: ["t1", "t2"] });
  assert.equal(tableBars(table("t1"), [r], 1000, true).length, 1);
  assert.equal(tableBars(table("t2"), [r], 1000, true).length, 1);
  assert.equal(tableBars(table("t3"), [r], 1000, true).length, 0);
});

test("barBox clamps a bar running past the axis", () => {
  const box = barBox({ r: res(), from: 1560, to: 1700, kind: "booked", overFrom: null, moved: false }, RANGE);
  assert.ok(Math.abs(box.left + box.width - 100) < 1e-9);
});

test("slot: snaps down to 30 min, 2 h long or up to the next booking", () => {
  const t = table();
  assert.deepEqual(slotAt(1300, t, [], { nowMin: 1000, isToday: true, range: RANGE }), { startMin: 1290, endMin: 1410 });
  const next = res({ startMin: 1350 });
  assert.deepEqual(slotAt(1300, t, [next], { nowMin: 1000, isToday: true, range: RANGE }), { startMin: 1290, endMin: 1350 });
  // Конец оси обрезает заготовку.
  assert.deepEqual(slotAt(1600, t, [], { nowMin: 1000, isToday: true, range: RANGE }), { startMin: 1590, endMin: 1620 });
});

test("slot: only on a free stretch", () => {
  const t = table();
  const busy = res({ startMin: 1260, durationMin: 120 });
  assert.equal(slotAt(1300, t, [busy], { nowMin: 1000, isToday: true, range: RANGE }), null);
  // Засидевшиеся держат стол до «сейчас»: ближайшие полчаса после «сейчас» — заняты.
  const over = res({ state: "seated", startMin: 1080, arrivedMin: 1080, durationMin: 60 });
  assert.deepEqual(slotAt(1215, t, [over], { nowMin: 1210, isToday: true, range: RANGE }), { startMin: 1230, endMin: 1350 });
  // Отменённая бронь стол не держит.
  assert.ok(slotAt(1300, t, [res({ startMin: 1260, state: "cancelled" })], { nowMin: 1000, isToday: true, range: RANGE }));
});

test("slot: none in the past or on a closed table; today not earlier than the next half-hour", () => {
  assert.equal(slotAt(1100, table(), [], { nowMin: 1215, isToday: true, range: RANGE }), null);
  assert.deepEqual(slotAt(1220, table(), [], { nowMin: 1215, isToday: true, range: RANGE }), { startMin: 1230, endMin: 1350 });
  assert.equal(slotAt(1300, table("t1", { closedToday: true }), [], { nowMin: 1000, isToday: true, range: RANGE }), null);
  // Другой день: прошлого нет.
  assert.deepEqual(slotAt(900, table(), [], { nowMin: 1215, isToday: false, range: RANGE }), { startMin: 900, endMin: 1020 });
});

test("slot: right after a bar ends, starts at the bar end rounded up to 5 min", () => {
  const t = table();
  const bar = res({ startMin: 1100, durationMin: 133 }); // до 1233 (20:33)
  // Указатель 20:40: получас 20:30 ещё занят — заготовка с 20:35.
  assert.deepEqual(slotAt(1240, t, [bar], { nowMin: 1000, isToday: true, range: RANGE }), { startMin: 1235, endMin: 1355 });
  // Указатель внутри брони — ничего.
  assert.equal(slotAt(1220, t, [bar], { nowMin: 1000, isToday: true, range: RANGE }), null);
  // После брони меньше 30 минут до следующей — места нет (решает fitsTable).
  const next = res({ id: "n", startMin: 1255 });
  assert.equal(slotAt(1240, t, [bar, next], { nowMin: 1000, isToday: true, range: RANGE }), null);
});

test("slot: overstaying guests end at now — slot starts right after, never far right of the pointer", () => {
  const t = table();
  const over = res({ state: "seated", startMin: 1080, arrivedMin: 1080, durationMin: 60 }); // засиделись, держат до «сейчас»
  // Сейчас 20:07: указатель 20:10 → получас 20:30 правее указателя на 20 минут — допустимо (один шаг).
  assert.deepEqual(slotAt(1210, t, [over], { nowMin: 1207, isToday: true, range: RANGE }), { startMin: 1230, endMin: 1350 });
  // Заготовка не начинается дальше шага правее указателя.
  for (let p = 1207; p < 1400; p += 7) {
    const slot = slotAt(p, t, [over], { nowMin: 1207, isToday: true, range: RANGE });
    if (slot) assert.ok(slot.startMin - p <= 30, `pointer ${p} → ${slot.startMin}`);
  }
});

test("bars: a seated move shows the guests on the new table from the move and a muted stint on the old one", () => {
  // Пришли в 20:00 за t1, в 20:50 пересадили за t2; бронь 20:00–22:00.
  const moved = res({
    id: "m", state: "seated", tableIds: ["t2"], startMin: 1200, arrivedMin: 1200, durationMin: 120,
    stints: [
      { tableId: "t1", fromMin: 1200, toMin: 1250, current: false },
      { tableId: "t2", fromMin: 1250, toMin: 1320, current: true },
    ],
  });
  // За t2 раньше вечером сидели другие и ушли в 20:40 — плашки не накладываются.
  const left = res({
    id: "left", state: "finished", tableIds: ["t2"], startMin: 1080, arrivedMin: 1080, finishedMin: 1240, durationMin: 180,
    stints: [{ tableId: "t2", fromMin: 1080, toMin: 1240, current: true }],
  });
  const t2 = tableBars(table("t2"), [moved, left], 1270, true);
  assert.deepEqual(t2.map((b) => [b.r.id, b.from, b.to, b.kind, b.moved]), [
    ["left", 1080, 1240, "done", false],
    ["m", 1250, 1320, "seated", false],
  ]);
  const t1 = tableBars(table("t1"), [moved, left], 1270, true);
  assert.deepEqual(t1.map((b) => [b.r.id, b.from, b.to, b.kind, b.moved]), [["m", 1200, 1250, "done", true]]);
});

test("bars: moved there and back draws two stints on the same table", () => {
  const r = res({
    id: "b", state: "seated", tableIds: ["t1"], startMin: 1200, arrivedMin: 1200, durationMin: 180,
    stints: [
      { tableId: "t1", fromMin: 1200, toMin: 1230, current: false },
      { tableId: "t2", fromMin: 1230, toMin: 1260, current: false },
      { tableId: "t1", fromMin: 1260, toMin: 1380, current: true },
    ],
  });
  assert.deepEqual(tableBars(table("t1"), [r], 1270, true).map((b) => [b.from, b.to, b.moved]), [[1200, 1230, true], [1260, 1380, false]]);
});

test("bars: the server overstay flag hatches the tail even if the device clock lags", () => {
  const r = res({
    state: "seated", startMin: 1080, arrivedMin: 1080, durationMin: 120,
    stints: [{ tableId: "t1", fromMin: 1080, toMin: 1262, current: true, overstay: true }],
  });
  const [bar] = tableBars(table(), [r], 1199, true); // часы устройства отстают
  assert.deepEqual([bar.from, bar.to, bar.overFrom], [1080, 1262, 1200]);
});

test("bars: departed overstayers are drawn until they left, hatched past the booking end", () => {
  // Бронь 18:00–20:00, засиделись, стол закрыли в 20:40: база держит стол до 20:00.
  const r = res({
    id: "late-leave", state: "finished", startMin: 1080, arrivedMin: 1080, durationMin: 120, finishedMin: 1240,
    stints: [{ tableId: "t1", fromMin: 1080, toMin: 1200, current: true }],
  });
  const [bar] = tableBars(table(), [r], 1300, true);
  assert.deepEqual([bar.from, bar.to, bar.overFrom, bar.kind], [1080, 1240, 1200, "done"]);
  // Проверки столов — по базе: с 20:00 стол свободен.
  assert.equal(fitsTable(table(), [r], { startMin: 1200, durationMin: 60, partySize: 2 }).ok, true);
  // Ушли раньше конца брони — без штриховки.
  const early = res({ state: "finished", startMin: 1080, arrivedMin: 1080, durationMin: 120, finishedMin: 1150,
    stints: [{ tableId: "t1", fromMin: 1080, toMin: 1150, current: true }] });
  assert.deepEqual(tableBars(table(), [early], 1300, true).map((b) => [b.to, b.overFrom]), [[1150, null]]);
});

test("overstay tail is clipped at the next booking's start on the same table", () => {
  const t = table();
  const a = res({ id: "a", state: "finished", startMin: 18 * 60, durationMin: 120, arrivedMin: 18 * 60, finishedMin: 20 * 60 + 40 });
  const b = res({ id: "b", startMin: 20 * 60 + 30, durationMin: 90 });
  const bars = tableBars(t, [a, b], 22 * 60, true);
  const barA = bars.find((x) => x.r.id === "a")!;
  assert.equal(barA.to, 20 * 60 + 30);
  assert.equal(barA.cut, true);
  assert.equal(barA.overFrom, 20 * 60);
  const barB = bars.find((x) => x.r.id === "b")!;
  assert.equal(barB.from, 20 * 60 + 30);
  assert.equal(barB.cut, false);
  // Без следующей брони хвост до ухода остаётся целым.
  const alone = tableBars(t, [a], 22 * 60, true)[0];
  assert.equal(alone.to, 20 * 60 + 40);
  assert.equal(alone.cut, false);
});

test("overlapping parties split the row height into lanes", () => {
  const seated = (id: string, from: number, durationMin = 120) => res({ id, state: "seated", startMin: from, arrivedMin: from, durationMin });
  const bars = tableBars(table(), [seated("a", 1140), seated("b", 1170), res({ id: "c", startMin: 1320 })], 1200, true);
  assert.deepEqual(barLanes(bars), [{ lane: 0, lanes: 2 }, { lane: 1, lanes: 2 }, { lane: 0, lanes: 1 }]);
  assert.deepEqual(barLanes([]), []);
});

test("overstay tail is cut by the next booking, not by guests sharing the table", () => {
  const over = res({ id: "a", state: "seated", startMin: 1000, arrivedMin: 1000, durationMin: 120 });
  const joined = res({ id: "b", state: "seated", startMin: 1150, arrivedMin: 1150 });
  const bars = tableBars(table(), [over, joined], 1200, true);
  assert.equal(bars[0].cut, false);
  assert.equal(bars[0].to, 1200);
});

test("open scroll: today goes to now with an hour of the past, another day to its first booking", () => {
  const width = 780; // 60px на час
  assert.equal(openScrollLeft([{ from: 900 }], 1200, true, RANGE, width), 300); // 20:00 → слева 19:00
  assert.equal(openScrollLeft([], 1200, true, RANGE, width), 300);
  // Только открылись: прошлого ещё нет — начало оси, а не минус.
  assert.equal(openScrollLeft([], 860, true, RANGE, width), 0);
  // Другой день: полчаса до первого резерва; резервов нет — начало оси.
  assert.equal(openScrollLeft([{ from: 1320 }, { from: 1200 }], 1500, false, RANGE, width), 330);
  assert.equal(openScrollLeft([], 1500, false, RANGE, width), 0);
  // «Сейчас» вне оси — как другой день.
  assert.equal(openScrollLeft([{ from: 1200 }], 400, true, RANGE, width), 330);
  assert.equal(openScrollLeft([{ from: 1200 }], 1200, true, RANGE, 0), 0);
});

test("overstay tail is urgent only when the table is needed by the next guests", () => {
  const seated = res({ id: "s", state: "seated", startMin: 1100, arrivedMin: 1100, durationMin: 120 }); // до 1220
  assert.equal(tableBars(table(), [seated], 1250, true)[0].urgent, false);
  assert.equal(tableBars(table(), [seated, res({ id: "n", startMin: 1300 })], 1250, true)[0].urgent, false);
  assert.equal(tableBars(table(), [seated, res({ id: "n", startMin: 1260 })], 1250, true)[0].urgent, true);
  assert.equal(tableBars(table(), [seated, res({ id: "n", startMin: 1240 })], 1250, true)[0].urgent, true);
});
